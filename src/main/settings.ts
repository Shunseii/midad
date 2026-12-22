import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeStorage } from "electron";
import type { PublicSettings, Theme } from "../shared/ipc";
import { ACCOUNTS, type CorpusCredentials, type Keyring, lookupCorpusCredentials } from "./corpus-credentials";

interface StoredSettings {
  /** Legacy: the corpus URL and key now live in the OS keyring; these stay only until moved there. */
  endpoint: string;
  /** Legacy. base64; encrypted with safeStorage when `encrypted` is true. */
  key: string | null;
  encrypted: boolean;
  /** Kept here so the window opens in the right colour before the page loads. */
  theme: Theme;
  /** The device-sync server's WebSocket URL. */
  syncUrl: string;
  /** base64; encrypted with the OS keychain when `syncTokenEncrypted` is true. */
  syncToken: string | null;
  syncTokenEncrypted: boolean;
  /** Off after Disconnect, which forgets the token and keeps the URL. */
  syncEnabled: boolean;
}

const EMPTY: StoredSettings = {
  endpoint: "",
  key: null,
  encrypted: false,
  theme: "system",
  syncUrl: "",
  syncToken: null,
  syncTokenEncrypted: false,
  syncEnabled: false,
};

/** Electron's safeStorage, or a stand-in for it in tests. */
export type Cipher = Pick<typeof safeStorage, "isEncryptionAvailable" | "encryptString" | "decryptString"> &
  Partial<Pick<typeof safeStorage, "getSelectedStorageBackend">>;

/**
 * Whether secrets are really encrypted by an OS keychain. On Linux without a keyring, safeStorage
 * still "encrypts" with a hardcoded password (the basic_text backend), which protects nothing.
 */
export const hasKeychain = ({ cipher, platform = process.platform }: { cipher: Cipher; platform?: NodeJS.Platform }) => {
  if (!cipher.isEncryptionAvailable()) return false;
  if (platform !== "linux") return true;
  try {
    return cipher.getSelectedStorageBackend?.() !== "basic_text";
  } catch {
    return false;
  }
};

export interface StoredSync {
  url: string;
  token: string | null;
  enabled: boolean;
  /** Whether the token is (or would be) stored encrypted by an OS keychain. */
  keychain: boolean;
}

export const createSettings = ({ dir, keyring, env = {}, cipher = safeStorage }: { dir: string; keyring: Keyring; env?: NodeJS.ProcessEnv; cipher?: Cipher }) => {
  const file = join(dir, "settings.json");

  const read = (): StoredSettings => {
    try {
      return { ...EMPTY, ...(JSON.parse(readFileSync(file, "utf8")) as Partial<StoredSettings>) };
    } catch {
      return EMPTY;
    }
  };

  const write = (settings: StoredSettings) => {
    writeFileSync(`${file}.tmp`, JSON.stringify(settings, null, 2));
    renameSync(`${file}.tmp`, file);
  };

  const encodeSecret = (secret: string): { value: string; encrypted: boolean } =>
    cipher.isEncryptionAvailable()
      ? { value: cipher.encryptString(secret).toString("base64"), encrypted: true }
      : { value: Buffer.from(secret, "utf8").toString("base64"), encrypted: false };

  const decodeSecret = ({ value, encrypted }: { value: string | null; encrypted: boolean }): string | null => {
    if (!value) return null;
    const bytes = Buffer.from(value, "base64");
    return encrypted ? cipher.decryptString(bytes) : bytes.toString("utf8");
  };

  const legacyCredentials = (): Partial<CorpusCredentials> => {
    const s = read();
    let key: string | null = null;
    try {
      key = decodeSecret({ value: s.key, encrypted: s.encrypted });
    } catch {
      // Encrypted under another keychain (a copied profile): as good as no key.
    }
    return { ...(s.endpoint ? { endpoint: s.endpoint } : {}), ...(key ? { key } : {}) };
  };
  const hasLegacy = () => {
    const s = read();
    return s.endpoint !== "" || s.key !== null;
  };
  const dropLegacy = () => write({ ...read(), endpoint: "", key: null, encrypted: false });

  /** Environment, then keyring; the old settings file only while the keyring can't be reached. */
  const lookup = (): Partial<CorpusCredentials> => {
    try {
      return lookupCorpusCredentials({ env, keyring });
    } catch (err) {
      if (hasLegacy()) return legacyCredentials();
      throw err;
    }
  };

  return {
    get: (): PublicSettings => {
      const found = lookup();
      return { endpoint: found.endpoint ?? "", hasKey: Boolean(found.key) };
    },

    /** Writes the keyring; a keyring that can't be reached is an error the Settings screen shows. */
    save: ({ endpoint, key }: { endpoint: string; key?: string }): PublicSettings => {
      const trimmed = endpoint.trim().replace(/\/+$/, "");
      const legacyKey = legacyCredentials().key;
      keyring.set(ACCOUNTS.endpoint, trimmed);
      if (key?.trim()) keyring.set(ACCOUNTS.key, key.trim());
      else if (legacyKey && !keyring.get(ACCOUNTS.key)) keyring.set(ACCOUNTS.key, legacyKey);
      if (hasLegacy()) dropLegacy();
      return { endpoint: trimmed, hasKey: Boolean(keyring.get(ACCOUNTS.key)) };
    },

    /**
     * Moves a URL and key saved by an older Midad from the settings file into the keyring, then
     * removes them from the file. Safe to run on every launch: it does nothing once they've moved,
     * and leaves them where they are when the keyring can't be reached.
     */
    migrateToKeyring: (): "moved" | "nothing" | "unavailable" => {
      if (!hasLegacy()) return "nothing";
      const old = legacyCredentials();
      try {
        if (old.endpoint && !keyring.get(ACCOUNTS.endpoint)) keyring.set(ACCOUNTS.endpoint, old.endpoint);
        if (old.key && !keyring.get(ACCOUNTS.key)) keyring.set(ACCOUNTS.key, old.key);
        if ((old.endpoint && !keyring.get(ACCOUNTS.endpoint)) || (old.key && !keyring.get(ACCOUNTS.key))) return "unavailable";
      } catch {
        return "unavailable";
      }
      dropLegacy();
      return "moved";
    },

    theme: (): Theme => read().theme,

    saveTheme: (theme: Theme) => write({ ...read(), theme }),

    /** The device-sync setup saved in Settings, token decrypted: for the main process only. */
    sync: (): StoredSync => {
      const s = read();
      let token: string | null = null;
      try {
        token = decodeSecret({ value: s.syncToken, encrypted: s.syncTokenEncrypted });
      } catch {
        // Encrypted under another keychain (a copied profile): as good as no token.
      }
      return { url: s.syncUrl, token, enabled: s.syncEnabled, keychain: hasKeychain({ cipher }) };
    },

    /** Saves the sync URL and turns sync on, with a new token when given (else the saved one stays). */
    saveSync: ({ url, token }: { url: string; token?: string }) => {
      const current = read();
      const encoded = token?.trim() ? encodeSecret(token.trim()) : null;
      write({
        ...current,
        syncUrl: url.trim(),
        syncEnabled: true,
        ...(encoded ? { syncToken: encoded.value, syncTokenEncrypted: encoded.encrypted } : {}),
      });
    },

    /** Turns sync off and forgets the token; the URL stays for connecting again. */
    forgetSync: () => write({ ...read(), syncEnabled: false, syncToken: null, syncTokenEncrypted: false }),

    /** The stored endpoint and key, or null when the corpus isn't configured yet. */
    credentials: (): CorpusCredentials | null => {
      const found = lookup();
      return found.endpoint && found.key ? { endpoint: found.endpoint, key: found.key } : null;
    },
  };
};

export type Settings = ReturnType<typeof createSettings>;
