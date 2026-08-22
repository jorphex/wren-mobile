/**
 * A bounded, insertion-ordered presentation queue. It is deliberately
 * imperative so WalletConnect events cannot race React state batching: the
 * hook updates this queue first, then mirrors its current item into state.
 */
export function createWalletConnectReviewQueue<
  Review extends Readonly<{ readonly reviewId: string }>,
>(maximum: number) {
  if (!Number.isSafeInteger(maximum) || maximum <= 0) {
    throw new Error("WalletConnect review queue capacity is invalid");
  }

  const reviews = new Map<string, Review>();

  const current = () => reviews.values().next().value as Review | undefined;

  return Object.freeze({
    current,
    enqueue(review: Review): Review | undefined {
      if (reviews.has(review.reviewId)) return current();
      if (reviews.size >= maximum) return undefined;
      reviews.set(review.reviewId, review);
      return current();
    },
    close(reviewId: string): Review | undefined {
      reviews.delete(reviewId);
      return current();
    },
    clear(): readonly Review[] {
      const pending = Object.freeze([...reviews.values()]);
      reviews.clear();
      return pending;
    },
    contains(reviewId: string) {
      return reviews.has(reviewId);
    },
    size() {
      return reviews.size;
    },
  });
}

export type WalletConnectAuthorityPresentation<Safe, Warning> =
  | Readonly<{
      readonly reviewId: string;
      readonly presentationKind: "safe";
      readonly presentation: Safe;
    }>
  | Readonly<{
      readonly reviewId: string;
      readonly presentationKind: "warning";
      readonly presentation: Warning;
    }>;

/** A single head is projected into React state, so two authority modals cannot coexist. */
export function projectWalletConnectAuthorityPresentation<Safe, Warning>(
  current: WalletConnectAuthorityPresentation<Safe, Warning> | undefined,
) {
  return Object.freeze({
    safe:
      current?.presentationKind === "safe" ? current.presentation : undefined,
    warning:
      current?.presentationKind === "warning"
        ? current.presentation
        : undefined,
  });
}
