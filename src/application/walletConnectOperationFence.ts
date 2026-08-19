/** Process-local UI fence; transport/session authority remains in WalletConnectTransport. */
export function createWalletConnectOperationFence() {
  let activeId: number | undefined;
  let sequence = 0;
  return Object.freeze({
    begin(): number {
      if (activeId !== undefined) {
        throw new Error("WalletConnect action already in progress");
      }
      activeId = ++sequence;
      return activeId;
    },
    complete(id: number): boolean {
      if (activeId !== id) return false;
      activeId = undefined;
      return true;
    },
  });
}
