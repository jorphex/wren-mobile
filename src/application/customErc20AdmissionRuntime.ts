import { getRandomBytesAsync } from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";

import { createRpcRouter } from "../adapters/rpc/router";
import {
  createCustomErc20AdmissionService,
  type CustomErc20AdmissionService,
} from "./customErc20Admission";

const services = new WeakMap<object, CustomErc20AdmissionService>();

/** One process-local capability registry per mounted public database handle. */
export function getCustomErc20AdmissionService(
  database: SQLiteDatabase,
): CustomErc20AdmissionService {
  const key = database as object;
  const existing = services.get(key);
  if (existing) return existing;
  const service = createCustomErc20AdmissionService(database, {
    createRpc: (chain) =>
      createRpcRouter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }),
    randomBytes: getRandomBytesAsync,
  });
  services.set(key, service);
  return service;
}
