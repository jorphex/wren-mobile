import WrenVaultModule from "../../../modules/wren-vault";
import {
  decodeNativeSigningProfile,
  publishNativeSigningProfiles,
  type ChainSigningProfile,
} from "../../domain/chainSigningProfiles";
import { createListenerSet } from "../../domain/listenerSet";

const listeners = createListenerSet();
let available = false;
let identity = "";
let initialLoad: Promise<void> | undefined;

function decodeProfileState(value: unknown) {
  const status = value as { canImport?: unknown; profiles?: unknown } | null;
  if (
    typeof status?.canImport !== "boolean" ||
    !Array.isArray(status.profiles) ||
    status.profiles.length > 16 ||
    (!status.canImport && status.profiles.length > 0)
  )
    throw new Error("Invalid signing profile status");
  const profiles = status.profiles.map(decodeNativeSigningProfile);
  if (new Set(profiles.map(({ id }) => id)).size !== profiles.length) {
    throw new Error("Duplicate signing profile");
  }
  return { canImport: status.canImport, profiles };
}

function publish(
  status: ReturnType<typeof decodeProfileState>,
  notify = true,
): void {
  const { profiles } = status;
  const next = profiles
    .map(({ signingProfileHash }) => signingProfileHash)
    .sort()
    .join(",");
  if (available === status.canImport && identity === next) return;
  available = status.canImport;
  identity = next;
  publishNativeSigningProfiles(profiles);
  if (notify) listeners.notify();
}

export function loadSigningProfiles(): Promise<void> {
  if (!initialLoad) {
    initialLoad = (async () => {
      const state = await WrenVaultModule.getSigningProfilesAsync?.();
      if (state !== undefined) publish(decodeProfileState(state));
    })().catch(() => {
      initialLoad = undefined;
    });
  }
  return initialLoad;
}

export async function reconcileSigningProfiles(
  registeredChainIds: readonly string[],
): Promise<void> {
  const state =
    await WrenVaultModule.reconcileSigningProfilesAsync?.(registeredChainIds);
  if (state !== undefined) publish(decodeProfileState(state));
}

export function canImportSigningProfiles(): boolean {
  return available;
}

export function subscribeToSigningProfiles(listener: () => void): () => void {
  return listeners.subscribe(listener);
}

export async function inspectSigningProfile(
  envelope: string,
): Promise<ChainSigningProfile> {
  return decodeNativeSigningProfile(
    await WrenVaultModule.inspectSigningProfileAsync?.(envelope),
  );
}

export async function importSigningProfile(
  envelope: string,
): Promise<() => void> {
  const state = decodeProfileState(
    await WrenVaultModule.importSigningProfileAsync?.(envelope),
  );
  // The registry publishes the profile together with its saved RPC proof.
  return () => publish(state, false);
}

export async function retireSigningProfile(chainId: string): Promise<void> {
  const state = await WrenVaultModule.retireSigningProfileAsync?.(chainId);
  if (state === null) throw new Error("Could not retire the signing profile");
  // The registry refresh after commit carries the origin of an add-chain request.
  if (state !== undefined) publish(decodeProfileState(state), false);
}
