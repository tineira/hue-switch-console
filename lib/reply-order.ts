// Keeps the newest answer: each request gets a number when it starts, and an answer is applied
// only if no later-started request was applied before it. A slow interval refresh that comes
// back after a newer post-save refresh can then never rewind the page (TIN-1363).

export type ReplyOrder = {
  /** Call when a request starts; pass the number to `accept` with its answer. */
  start: () => number;
  /** Whether the answer of request `n` may be applied; true marks it the newest applied. */
  accept: (n: number) => boolean;
};

export function replyOrder(): ReplyOrder {
  let issued = 0;
  let applied = 0;
  return {
    start: () => ++issued,
    accept: (n) => {
      if (n <= applied) return false;
      applied = n;
      return true;
    },
  };
}
