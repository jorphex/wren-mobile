import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_EVM_CHAINS } from "../domain/chain";
import {
  buildEndpointEditedChain,
  moveRpcEndpoint,
  nextRpcEndpointId,
} from "./chainEndpointEditor";

test("builds a bounded ordered endpoint edit without changing chain identity", () => {
  const original = DEFAULT_EVM_CHAINS[0]!;
  const endpoints = [
    original.rpcEndpoints[0]!,
    {
      id: nextRpcEndpointId(original.rpcEndpoints),
      url: "https://rpc.example/",
      enabled: true,
    },
  ];
  const edited = buildEndpointEditedChain(original, endpoints);
  assert.equal(edited.id, original.id);
  assert.equal(edited.source, original.source);
  assert.deepEqual(
    moveRpcEndpoint(edited.rpcEndpoints, 1, -1).map(({ id }) => id),
    [endpoints[1]!.id, endpoints[0]!.id],
  );
  assert.throws(() =>
    buildEndpointEditedChain(
      original,
      endpoints.map((endpoint) => ({ ...endpoint, enabled: false })),
    ),
  );
  assert.throws(() =>
    buildEndpointEditedChain(original, [
      endpoints[0]!,
      { ...endpoints[1]!, url: endpoints[0]!.url },
    ]),
  );
});
