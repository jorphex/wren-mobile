import assert from "node:assert/strict";
import test from "node:test";

import { startEarnReadLifecycle } from "./earnReadLifecycle";

test("installs lifecycle and authority listeners before sampling and loading", () => {
  const events: string[] = [];
  const stop = startEarnReadLifecycle({
    getAppState: () => {
      events.push("sample");
      return "active";
    },
    subscribeAppState: () => {
      events.push("app-listener");
      return () => events.push("remove-app");
    },
    subscribeAuthority: () => {
      events.push("authority-listener");
      return () => events.push("remove-authority");
    },
    invalidate: () => events.push("invalidate"),
    load: () => events.push("load"),
    suspend: (reason) => events.push(`suspend:${reason}`),
  });

  assert.deepEqual(events, [
    "app-listener",
    "authority-listener",
    "sample",
    "load",
  ]);
  stop();
  assert.deepEqual(events.slice(4), [
    "remove-authority",
    "remove-app",
    "invalidate",
  ]);
});

test("background and authority changes invalidate before suspension or reload", () => {
  const events: string[] = [];
  let appListener: ((state: string) => void) | undefined;
  let authorityListener: (() => void) | undefined;
  const stop = startEarnReadLifecycle({
    getAppState: () => "active",
    subscribeAppState: (listener) => {
      appListener = listener;
      return () => undefined;
    },
    subscribeAuthority: (listener) => {
      authorityListener = listener;
      return () => undefined;
    },
    invalidate: () => events.push("invalidate"),
    load: () => events.push("load"),
    suspend: (reason) => events.push(`suspend:${reason}`),
  });
  events.length = 0;

  appListener?.("background");
  assert.deepEqual(events, ["invalidate", "suspend:background"]);
  events.length = 0;
  authorityListener?.();
  assert.deepEqual(events, ["invalidate", "suspend:authority-changed", "load"]);

  stop();
});

test("a position owner may invalidate on registry change without reloading stale props", () => {
  const events: string[] = [];
  let authorityListener: (() => void) | undefined;
  const stop = startEarnReadLifecycle({
    getAppState: () => "active",
    subscribeAppState: () => () => undefined,
    subscribeAuthority: (listener) => {
      authorityListener = listener;
      return () => undefined;
    },
    reloadOnAuthorityChange: false,
    invalidate: () => events.push("invalidate"),
    load: () => events.push("load"),
    suspend: (reason) => events.push(`suspend:${reason}`),
  });
  events.length = 0;

  authorityListener?.();
  assert.deepEqual(events, ["invalidate", "suspend:authority-changed"]);
  stop();
});

test("an initially inactive route suspends without starting a read", () => {
  const events: string[] = [];
  const stop = startEarnReadLifecycle({
    getAppState: () => "background",
    subscribeAppState: () => () => undefined,
    invalidate: () => events.push("invalidate"),
    load: () => events.push("load"),
    suspend: (reason) => events.push(`suspend:${reason}`),
  });
  assert.deepEqual(events, ["invalidate", "suspend:background"]);
  stop();
});

test("an authority change during listener installation cannot start stale position props", () => {
  const events: string[] = [];
  const stop = startEarnReadLifecycle({
    getAppState: () => "active",
    subscribeAppState: () => () => undefined,
    subscribeAuthority: (listener) => {
      listener();
      return () => undefined;
    },
    reloadOnAuthorityChange: false,
    invalidate: () => events.push("invalidate"),
    load: () => events.push("load"),
    suspend: (reason) => events.push(`suspend:${reason}`),
  });

  assert.deepEqual(events, ["invalidate", "suspend:authority-changed"]);
  stop();
});

test("foreground events during installation do not duplicate the initial load", () => {
  const events: string[] = [];
  const stop = startEarnReadLifecycle({
    getAppState: () => "active",
    subscribeAppState: (listener) => {
      listener("active");
      return () => undefined;
    },
    invalidate: () => events.push("invalidate"),
    load: () => events.push("load"),
    suspend: (reason) => events.push(`suspend:${reason}`),
  });

  assert.deepEqual(events, ["load"]);
  stop();
});
