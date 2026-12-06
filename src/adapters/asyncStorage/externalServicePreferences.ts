import { createListenerSet } from "../../domain/listenerSet";

const STORAGE_KEY = "wren.privacy.external-services.v1";
const SERVICES = ["prices", "earn"] as const;

type Service = (typeof SERVICES)[number];
type Choice = "enabled" | Service;
type Preferences = Readonly<Record<Choice, boolean>>;
type Phase = "loading" | "ready" | "saving" | "read-error" | "save-error";
type Snapshot = Readonly<{
  phase: Phase;
  preferences: Preferences | undefined;
  prices: AbortSignal | undefined;
  earn: AbortSignal | undefined;
}>;

const DEFAULTS: Preferences = Object.freeze({
  enabled: true,
  prices: true,
  earn: true,
});

function decode(value: string | null): Preferences {
  if (value === null) return DEFAULTS;
  try {
    const { enabled, prices, earn } = JSON.parse(value);
    if (
      typeof enabled === "boolean" &&
      typeof prices === "boolean" &&
      typeof earn === "boolean"
    ) {
      return { enabled, prices, earn };
    }
  } catch {
    // Invalid settings must never grant optional network access.
  }
  return { ...DEFAULTS, enabled: false };
}

function nextPreferences(
  current: Preferences,
  choice: Choice,
  enabled: boolean,
): Preferences {
  if (choice === "enabled") {
    return { enabled, prices: enabled, earn: enabled };
  }
  const prices =
    choice === "prices" ? enabled : current.enabled && current.prices;
  const earn = choice === "earn" ? enabled : current.enabled && current.earn;
  return { enabled: prices || earn, prices, earn };
}

export function createExternalServicePreferences(
  storage: Readonly<{
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
  }>,
) {
  let snapshot: Snapshot = Object.freeze({
    phase: "loading",
    preferences: undefined,
    prices: undefined,
    earn: undefined,
  });
  let readPending: Promise<void> | undefined;
  let unsaved: Preferences | undefined;
  const listeners = createListenerSet();
  const controllers: Partial<Record<Service, AbortController>> = {};

  const publish = (phase: Phase, preferences?: Preferences) => {
    const revoked: AbortController[] = [];
    for (const service of SERVICES) {
      if (preferences?.enabled && preferences[service]) {
        controllers[service] ??= new AbortController();
      } else {
        const controller = controllers[service];
        if (controller) revoked.push(controller);
        delete controllers[service];
      }
    }
    snapshot = Object.freeze({
      phase,
      preferences: preferences && Object.freeze(preferences),
      prices: controllers.prices?.signal,
      earn: controllers.earn?.signal,
    });
    for (const controller of revoked) controller.abort();
    listeners.notify();
  };

  const load = () => {
    if (snapshot.preferences) return;
    return (readPending ??= Promise.resolve()
      .then(() => storage.getItem(STORAGE_KEY))
      .then(
        (value) => publish("ready", decode(value)),
        () => publish("read-error"),
      )
      .finally(() => {
        readPending = undefined;
      }));
  };

  const save = async (next: Preferences) => {
    const current = snapshot.preferences;
    if (!current || snapshot.phase === "saving") return;
    // Take revocations immediately. Grants need a successful write.
    const restricted = {
      enabled: current.enabled && next.enabled,
      prices: current.prices && next.prices,
      earn: current.earn && next.earn,
    };
    publish("saving", restricted);
    try {
      await storage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      unsaved = next;
      publish("save-error", restricted);
      return;
    }
    unsaved = undefined;
    publish("ready", next);
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: listeners.subscribe,
    load,
    async set(choice: Choice, enabled: boolean) {
      const current = snapshot.preferences;
      if (current) await save(nextPreferences(current, choice, enabled));
    },
    async retrySave() {
      if (unsaved) await save(unsaved);
    },
  };
}
