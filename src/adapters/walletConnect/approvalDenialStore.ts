import type { AsyncStringKeyValueStore } from "./requestJournal";

const STORAGE_KEY = "wren.walletconnect.approval-denials.v1";
const TOPIC = /^[0-9a-f]{64}$/u;
const FINGERPRINT = /^0x[0-9a-f]{64}$/u;
const MAX_DENIALS = 256;
export const MAX_APPROVAL_DENIAL_TOPICS = 64;

export type WalletConnectApprovalDenial = Readonly<{
  readonly pairingTopic: string;
  readonly namespaceFingerprint: `0x${string}`;
  readonly expiresAt: number;
  /** Sessions that existed before the failed approval are never candidates. */
  readonly topicsBefore: readonly string[];
}>;

function markerKey(marker: WalletConnectApprovalDenial) {
  return `${marker.pairingTopic}:${marker.namespaceFingerprint}`;
}

function decode(value: string | null, now: number) {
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
    const denials = (parsed as { denials?: unknown }).denials;
    if (!Array.isArray(denials) || denials.length > MAX_DENIALS) {
      return undefined;
    }
    const decoded: WalletConnectApprovalDenial[] = [];
    for (const denial of denials) {
      if (
        typeof denial !== "object" ||
        denial === null ||
        Array.isArray(denial)
      ) {
        return undefined;
      }
      const record = denial as {
        readonly expiresAt?: unknown;
        readonly namespaceFingerprint?: unknown;
        readonly pairingTopic?: unknown;
        readonly topicsBefore?: unknown;
      };
      if (
        typeof record.pairingTopic !== "string" ||
        !TOPIC.test(record.pairingTopic) ||
        typeof record.namespaceFingerprint !== "string" ||
        !FINGERPRINT.test(record.namespaceFingerprint) ||
        typeof record.expiresAt !== "number" ||
        !Number.isSafeInteger(record.expiresAt) ||
        record.expiresAt <= 0 ||
        !Array.isArray(record.topicsBefore) ||
        record.topicsBefore.length > MAX_APPROVAL_DENIAL_TOPICS ||
        record.topicsBefore.some(
          (topic) => typeof topic !== "string" || !TOPIC.test(topic),
        ) ||
        new Set(record.topicsBefore).size !== record.topicsBefore.length
      ) {
        return undefined;
      }
      if (record.expiresAt <= now) continue;
      decoded.push(
        Object.freeze({
          pairingTopic: record.pairingTopic,
          namespaceFingerprint: record.namespaceFingerprint as `0x${string}`,
          expiresAt: record.expiresAt,
          topicsBefore: Object.freeze([...record.topicsBefore].sort()),
        }),
      );
    }
    if (new Set(decoded.map(markerKey)).size !== decoded.length)
      return undefined;
    return decoded.sort(
      (left, right) =>
        left.expiresAt - right.expiresAt ||
        markerKey(left).localeCompare(markerKey(right)),
    );
  } catch {
    return undefined;
  }
}

/**
 * Persists bounded public-only markers for approvals that timed out or failed before their
 * protocol session arrived. A later matching session is locally denied before it can serve a
 * request, including after an application restart.
 */
export class WalletConnectApprovalDenialStore {
  private markers: WalletConnectApprovalDenial[] | undefined;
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

  private async load(now: number) {
    if (this.unavailable) return undefined;
    if (this.markers)
      return this.markers.filter((marker) => marker.expiresAt > now);
    try {
      const markers = decode(await this.storage.getItem(STORAGE_KEY), now);
      if (!markers) {
        this.unavailable = true;
        return undefined;
      }
      this.markers = markers;
      return markers;
    } catch {
      this.unavailable = true;
      return undefined;
    }
  }

  private async replace(markers: readonly WalletConnectApprovalDenial[]) {
    try {
      await this.storage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: 1, denials: markers }),
      );
      this.markers = [...markers];
      return true;
    } catch {
      this.unavailable = true;
      return false;
    }
  }

  async list(now = Math.floor(Date.now() / 1_000)) {
    return this.run(async () => {
      const markers = await this.load(now);
      if (!markers) return undefined;
      return Object.freeze([...markers]);
    });
  }

  async record(marker: WalletConnectApprovalDenial) {
    return this.run(async () => {
      const markers = await this.load(Math.floor(Date.now() / 1_000));
      if (!markers || marker.expiresAt <= Math.floor(Date.now() / 1_000)) {
        return false;
      }
      const unique = new Map(
        markers.map((candidate) => [markerKey(candidate), candidate]),
      );
      unique.set(markerKey(marker), marker);
      const next = [...unique.values()]
        .sort(
          (left, right) =>
            left.expiresAt - right.expiresAt ||
            markerKey(left).localeCompare(markerKey(right)),
        )
        .slice(-MAX_DENIALS);
      return this.replace(next);
    });
  }

  async retire(marker: WalletConnectApprovalDenial) {
    return this.run(async () => {
      const markers = await this.load(Math.floor(Date.now() / 1_000));
      if (!markers) return false;
      return this.replace(
        markers.filter(
          (candidate) => markerKey(candidate) !== markerKey(marker),
        ),
      );
    });
  }
}
