import { createListenerSet } from "../../domain/listenerSet";

const PREFERENCES_KEY = "wren.privacy.activity-notifications.v1";
const RESERVATIONS_KEY = "wren.privacy.activity-notification-reservations.v1";

export const MAX_ACTIVITY_NOTIFICATION_RESERVATIONS = 500;

export type ActivityNotificationCategory =
  "incomingTransfers" | "externalActivity" | "watchAddresses";

export interface ActivityNotificationCategorySetting {
  readonly enabled: boolean;
  readonly enabledAtMs: number | null;
}

export type ActivityNotificationPreferences = Readonly<
  Record<ActivityNotificationCategory, ActivityNotificationCategorySetting>
>;

export interface ActivityNotificationStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

const CATEGORIES: readonly ActivityNotificationCategory[] = Object.freeze([
  "incomingTransfers",
  "externalActivity",
  "watchAddresses",
]);

const CHAIN_ID = /^eip155:[1-9][0-9]*$/u;
const HASH = /^0x[0-9a-f]{64}$/u;

function disabledCategory(): ActivityNotificationCategorySetting {
  return Object.freeze({ enabled: false, enabledAtMs: null });
}

export const DEFAULT_ACTIVITY_NOTIFICATION_PREFERENCES: ActivityNotificationPreferences =
  Object.freeze({
    incomingTransfers: disabledCategory(),
    externalActivity: disabledCategory(),
    watchAddresses: disabledCategory(),
  });

function decodeCategory(
  candidate: unknown,
): ActivityNotificationCategorySetting {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return disabledCategory();
  }
  const value = candidate as Record<string, unknown>;
  if (
    value.enabled === true &&
    typeof value.enabledAtMs === "number" &&
    Number.isSafeInteger(value.enabledAtMs) &&
    value.enabledAtMs > 0
  ) {
    return Object.freeze({ enabled: true, enabledAtMs: value.enabledAtMs });
  }
  return disabledCategory();
}

function decodePreferences(
  raw: string | null,
): ActivityNotificationPreferences {
  if (raw === null) return DEFAULT_ACTIVITY_NOTIFICATION_PREFERENCES;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return DEFAULT_ACTIVITY_NOTIFICATION_PREFERENCES;
    }
    return Object.freeze({
      incomingTransfers: decodeCategory(parsed.incomingTransfers),
      externalActivity: decodeCategory(parsed.externalActivity),
      watchAddresses: decodeCategory(parsed.watchAddresses),
    });
  } catch {
    // Corrupt or unreadable settings fail closed so background alerts stay off.
    return DEFAULT_ACTIVITY_NOTIFICATION_PREFERENCES;
  }
}

function reservationKey(
  chainId: `eip155:${string}`,
  hash: `0x${string}`,
  category: ActivityNotificationCategory,
): string {
  return `${chainId}:${hash.toLowerCase()}:${category}`;
}

interface ReservationRecord {
  readonly key: string;
  readonly reservedAtMs: number;
}

function decodeReservations(raw: string | null): ReservationRecord[] {
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: ReservationRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      if (
        typeof record.key === "string" &&
        record.key.length > 0 &&
        record.key.length <= 140 &&
        typeof record.reservedAtMs === "number" &&
        Number.isSafeInteger(record.reservedAtMs) &&
        record.reservedAtMs > 0
      ) {
        valid.push({ key: record.key, reservedAtMs: record.reservedAtMs });
      }
    }
    return valid.slice(-MAX_ACTIVITY_NOTIFICATION_RESERVATIONS);
  } catch {
    return [];
  }
}

export function anyActivityNotificationCategoryEnabled(
  preferences: ActivityNotificationPreferences,
): boolean {
  return CATEGORIES.some((category) => preferences[category].enabled);
}

export function createActivityNotificationPreferencesStore(
  storage: ActivityNotificationStorage,
) {
  const listeners = createListenerSet();
  let reservationQueue: Promise<unknown> = Promise.resolve();

  const readPreferences =
    async (): Promise<ActivityNotificationPreferences> => {
      const raw = await storage.getItem(PREFERENCES_KEY);
      return decodePreferences(raw);
    };

  const setCategory = async (
    category: ActivityNotificationCategory,
    enabled: boolean,
    nowMs = Date.now(),
  ): Promise<ActivityNotificationPreferences> => {
    if (enabled && (!Number.isSafeInteger(nowMs) || nowMs <= 0)) {
      throw new Error("Invalid activity notification clock");
    }
    const current = await readPreferences();
    if (current[category].enabled === enabled) {
      return current;
    }
    const next: ActivityNotificationPreferences = Object.freeze({
      ...current,
      [category]: enabled
        ? Object.freeze({ enabled: true, enabledAtMs: nowMs })
        : disabledCategory(),
    });
    await storage.setItem(PREFERENCES_KEY, JSON.stringify(next));
    listeners.notify();
    return next;
  };

  const reserve = (
    chainId: `eip155:${string}`,
    hash: `0x${string}`,
    category: ActivityNotificationCategory,
    reservedAtMs: number,
  ): Promise<boolean> => {
    if (
      !CHAIN_ID.test(chainId) ||
      !HASH.test(hash) ||
      !Number.isSafeInteger(reservedAtMs) ||
      reservedAtMs <= 0
    ) {
      return Promise.resolve(false);
    }
    const key = reservationKey(chainId, hash, category);
    const run = async (): Promise<boolean> => {
      const existing = decodeReservations(
        await storage.getItem(RESERVATIONS_KEY),
      );
      if (existing.some((entry) => entry.key === key)) {
        return false;
      }
      const next = [...existing, { key, reservedAtMs }].slice(
        -MAX_ACTIVITY_NOTIFICATION_RESERVATIONS,
      );
      await storage.setItem(RESERVATIONS_KEY, JSON.stringify(next));
      return true;
    };
    const nextOp = reservationQueue.then(run, run);
    reservationQueue = nextOp.catch(() => undefined);
    return nextOp;
  };

  return {
    readPreferences,
    setCategory,
    reserve,
    subscribe: listeners.subscribe,
  };
}
