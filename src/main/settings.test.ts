import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Keyring, keyringService, memoryKeyring } from "./corpus-credentials";
import { type Cipher, createSettings } from "./settings";

const KEY = "corpus-key-0123456789";

/** Reverses the bytes and marks them, so a stored key is visibly not the plain text. */
const cipher: Cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`enc:${[...text].reverse().join("")}`),
  decryptString: (bytes) => [...bytes.toString().slice(4)].reverse().join(""),
};

const unreachable: Keyring = {
  get: () => {
    throw new Error("no Secret Service");
  },
  set: () => {
    throw new Error("no Secret Service");
  },
  delete: () => {
    throw new Error("no Secret Service");
  },
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "midad-settings-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => readFileSync(join(dir, "settings.json"), "utf8");
/** A settings file as Midad 0.8 wrote it: the URL in the clear, the key encrypted with safeStorage. */
const writeLegacy = () =>
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ endpoint: "https://old.corpus.dev", key: cipher.encryptString(KEY).toString("base64"), encrypted: true, theme: "dark" }));

describe("corpus credentials", () => {
  it("saves the URL and key to the keyring, never to the settings file", () => {
    const keyring = memoryKeyring();
    const settings = createSettings({ dir, cipher, keyring });
    settings.saveTheme("dark");
    expect(settings.save({ endpoint: "https://corpus.dev/ ", key: ` ${KEY} ` })).toEqual({ endpoint: "https://corpus.dev", hasKey: true });
    expect(keyring.get("corpus-key")).toBe(KEY);
    expect(file()).not.toContain(KEY);
    expect(file()).not.toContain("corpus.dev");
    expect(createSettings({ dir, cipher, keyring }).credentials()).toEqual({ endpoint: "https://corpus.dev", key: KEY });
  });

  it("keeps the saved key when only the URL changes", () => {
    const keyring = memoryKeyring();
    const settings = createSettings({ dir, cipher, keyring });
    settings.save({ endpoint: "https://a.dev", key: KEY });
    settings.save({ endpoint: "https://b.dev" });
    expect(settings.credentials()).toEqual({ endpoint: "https://b.dev", key: KEY });
  });

  it("takes each value from the environment before the keyring", () => {
    const keyring = memoryKeyring();
    createSettings({ dir, cipher, keyring }).save({ endpoint: "https://kept.dev", key: KEY });
    const settings = createSettings({ dir, cipher, keyring, env: { MIDAD_CORPUS_KEY: "from-env" } });
    expect(settings.credentials()).toEqual({ endpoint: "https://kept.dev", key: "from-env" });
  });

  it("is not set up until both the URL and key are there", () => {
    const settings = createSettings({ dir, cipher, keyring: memoryKeyring(), env: { MIDAD_CORPUS_URL: "https://corpus.dev" } });
    expect(settings.credentials()).toBeNull();
    expect(settings.get()).toEqual({ endpoint: "https://corpus.dev", hasKey: false });
  });

  it("fails a save loudly when the keyring can't be reached", () => {
    expect(() => createSettings({ dir, cipher, keyring: unreachable }).save({ endpoint: "https://corpus.dev", key: KEY })).toThrow(/no Secret Service/);
  });
});

describe("moving an older Midad's URL and key to the keyring", () => {
  it("moves them, removes them from the file, and keeps the other settings", () => {
    writeLegacy();
    const keyring = memoryKeyring();
    const settings = createSettings({ dir, cipher, keyring });
    expect(settings.migrateToKeyring()).toBe("moved");
    expect(keyring.get("corpus-url")).toBe("https://old.corpus.dev");
    expect(keyring.get("corpus-key")).toBe(KEY);
    expect(JSON.parse(file())).toMatchObject({ endpoint: "", key: null, theme: "dark" });
    expect(settings.credentials()).toEqual({ endpoint: "https://old.corpus.dev", key: KEY });
  });

  it("does nothing the second time", () => {
    writeLegacy();
    const keyring = memoryKeyring();
    createSettings({ dir, cipher, keyring }).migrateToKeyring();
    keyring.set("corpus-key", "changed-since");
    expect(createSettings({ dir, cipher, keyring }).migrateToKeyring()).toBe("nothing");
    expect(keyring.get("corpus-key")).toBe("changed-since");
  });

  it("leaves a key already in the keyring alone", () => {
    writeLegacy();
    const keyring = memoryKeyring();
    keyring.set("corpus-key", "newer");
    createSettings({ dir, cipher, keyring }).migrateToKeyring();
    expect(keyring.get("corpus-key")).toBe("newer");
    expect(keyring.get("corpus-url")).toBe("https://old.corpus.dev");
  });

  it("keeps them in the file, still usable, when the keyring can't be reached", () => {
    writeLegacy();
    const settings = createSettings({ dir, cipher, keyring: unreachable });
    expect(settings.migrateToKeyring()).toBe("unavailable");
    expect(JSON.parse(file())).toMatchObject({ endpoint: "https://old.corpus.dev", encrypted: true });
    expect(settings.credentials()).toEqual({ endpoint: "https://old.corpus.dev", key: KEY });
  });
});

describe("keyringService", () => {
  it("gives a separate profile its own entries, so it can't overwrite the reader's", () => {
    expect(keyringService({})).toBe("midad");
    expect(keyringService({ MIDAD_USER_DATA: "/tmp/e2e/a" })).toBe("midad:/tmp/e2e/a");
  });
});
