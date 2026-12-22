import { resolve } from "node:path";
import { Entry } from "@napi-rs/keyring";

/**
 * The corpus URL and key, shared by the app, the midad CLI and the corpus MCP server.
 *
 * Each value is looked up on its own: an environment variable wins (Ask AI passes them on to the
 * processes it starts), otherwise the OS keyring (macOS Keychain, Windows Credential Manager, Linux
 * Secret Service). Settings writes the keyring; nothing is written to a file.
 */

export interface CorpusCredentials {
  endpoint: string;
  key: string;
}

/** A place to keep secrets by account name. */
export interface Keyring {
  get(account: string): string | null;
  set(account: string, value: string): void;
  delete(account: string): void;
}

export const ACCOUNTS = { endpoint: "corpus-url", key: "corpus-key" } as const;
export const ENV = { endpoint: "MIDAD_CORPUS_URL", key: "MIDAD_CORPUS_KEY" } as const;

export class KeyringUnavailableError extends Error {
  constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const linux = process.platform === "linux" ? " On Linux this needs a Secret Service (GNOME Keyring or KWallet) running in your session." : "";
    super(`The OS keyring isn't available (${detail}).${linux} Set ${ENV.endpoint} and ${ENV.key} instead.`);
  }
}

/**
 * The keyring's service name. A profile other than the reader's own (MIDAD_USER_DATA: tests and
 * trial launches) gets its own, so it can never overwrite the reader's credentials.
 */
export const keyringService = (env: NodeJS.ProcessEnv): string => (env.MIDAD_USER_DATA ? `midad:${resolve(env.MIDAD_USER_DATA)}` : "midad");

const guarded = <T>(op: () => T): T => {
  try {
    return op();
  } catch (err) {
    throw new KeyringUnavailableError(err);
  }
};

export const osKeyring = (service: string): Keyring => ({
  get: (account) => guarded(() => new Entry(service, account).getPassword()),
  set: (account, value) => guarded(() => new Entry(service, account).setPassword(value)),
  delete: (account) => {
    guarded(() => new Entry(service, account).deletePassword());
  },
});

/** For tests and isolated end-to-end runs (MIDAD_KEYRING=memory): lives as long as the process. */
export const memoryKeyring = (): Keyring => {
  const values = new Map<string, string>();
  return {
    get: (account) => values.get(account) ?? null,
    set: (account, value) => void values.set(account, value),
    delete: (account) => void values.delete(account),
  };
};

export const keyringFor = (env: NodeJS.ProcessEnv): Keyring => (env.MIDAD_KEYRING === "memory" ? memoryKeyring() : osKeyring(keyringService(env)));

/** Whichever of the URL and key are set, each from the environment first, then the keyring. */
export const lookupCorpusCredentials = ({ env, keyring }: { env: NodeJS.ProcessEnv; keyring: Keyring }): Partial<CorpusCredentials> => {
  const endpoint = env[ENV.endpoint] || keyring.get(ACCOUNTS.endpoint);
  const key = env[ENV.key] || keyring.get(ACCOUNTS.key);
  return { ...(endpoint ? { endpoint } : {}), ...(key ? { key } : {}) };
};

/** The URL and key, or null when either is missing. */
export const readCorpusCredentials = ({ env, keyring }: { env: NodeJS.ProcessEnv; keyring: Keyring }): CorpusCredentials | null => {
  const { endpoint, key } = lookupCorpusCredentials({ env, keyring });
  return endpoint && key ? { endpoint, key } : null;
};
