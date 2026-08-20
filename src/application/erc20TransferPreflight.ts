import {
  createErc20TransferPreflight,
  prepareErc20TransferPreflight,
  type Erc20TransferPreflight,
  type Erc20TransferPreflightInput,
} from "../domain/erc20TransferPreflight";
import type { ContractCallSimulationProof } from "../domain/contractCallPreflight";

/**
 * Boundary for a native-owned fresh reader. It intentionally accepts only
 * canonical-block observations supplied in the same read session; portfolio
 * cache snapshots and WalletConnect requests have no representation here.
 */
export function buildErc20TransferPreflightFromFreshEvidence(
  input: Erc20TransferPreflightInput,
  simulation: ContractCallSimulationProof,
  evaluatedAtMs: number,
): Erc20TransferPreflight {
  return createErc20TransferPreflight({
    prepared: prepareErc20TransferPreflight(input),
    simulation,
    evaluatedAtMs,
  });
}
