import type { AsyncStringKeyValueStore } from "./requestJournal";

const STORAGE_KEY = "wren.walletconnect.revoked-topics.v1";
const TOPIC = /^[0-9a-f]{64}$/;
const MAX_TOPICS = 4_096;

function decode(value: string | null) {
  if (value === null) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      (parsed as { version?: unknown }).version !== 1
    ) {
      return undefined;
    }
    const topics = (parsed as { topics?: unknown }).topics;
    if (
      !Array.isArray(topics) ||
      topics.length > MAX_TOPICS ||
      topics.some((topic) => typeof topic !== "string" || !TOPIC.test(topic)) ||
      new Set(topics).size !== topics.length
    ) {
      return undefined;
    }
    return [...topics].sort();
  } catch {
    return undefined;
  }
}

/** Durable local denial for sessions whose disconnect has not been confirmed. */
export class WalletConnectRevocationStore {
  private topics: string[] | undefined;
  private unavailable = false;
  private transition: Promise<void> = Promise.resolve();

  constructor(private readonly storage: AsyncStringKeyValueStore) {}

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.transition.then(operation, operation);
    this.transition = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async load() {
    if (this.unavailable) return undefined;
    if (this.topics) return this.topics;
    try {
      const topics = decode(await this.storage.getItem(STORAGE_KEY));
      if (!topics) {
        this.unavailable = true;
        return undefined;
      }
      this.topics = topics;
      return topics;
    } catch {
      this.unavailable = true;
      return undefined;
    }
  }

  private async replace(topics: string[]) {
    try {
      await this.storage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: 1, topics }),
      );
      this.topics = topics;
      return true;
    } catch {
      this.unavailable = true;
      return false;
    }
  }

  async list(): Promise<readonly string[] | undefined> {
    return this.run(async () => {
      const topics = await this.load();
      return topics ? Object.freeze([...topics]) : undefined;
    });
  }

  async revoke(topic: string) {
    if (!TOPIC.test(topic)) return false;
    return this.run(async () => {
      const topics = await this.load();
      if (!topics) return false;
      if (topics.includes(topic)) return true;
      if (topics.length >= MAX_TOPICS) return false;
      return this.replace([...topics, topic].sort());
    });
  }

  async confirmRemoved(topic: string) {
    if (!TOPIC.test(topic)) return false;
    return this.run(async () => {
      const topics = await this.load();
      if (!topics) return false;
      if (!topics.includes(topic)) return true;
      return this.replace(topics.filter((candidate) => candidate !== topic));
    });
  }
}
