/**
 * What the fictional example has to give, worked out by hand from the brief of release 0.7.0.
 * Kept apart from the code: a number that changes here is a changed definition.
 */
export const REACH_A = {
  15: { before: 1, after: 1, lost: 0, gained: 0, change: 0, comparable: 4, eligible: 5 },
  30: { before: 2, after: 1, lost: 1, gained: 0, change: -1, comparable: 4, eligible: 5 },
  45: { before: 3, after: 3, lost: 0, gained: 0, change: 0, comparable: 4, eligible: 5 },
  60: { before: 4, after: 4, lost: 0, gained: 0, change: 0, comparable: 4, eligible: 5 },
} as const;

/** One destination appears and another one disappears. */
export const SWAP_B = { before: 3, after: 3, lost: 1, gained: 1, change: 0, comparable: 5 };

export const TRAVELERS = {
  completed: 3,
  lost: 1,
  unresolved: 1,
  unchanged: 1,
  gained: 0,
  incomplete: 0,
  removed: 0,
  coverage: { numerator: 4, denominator: 5 },
  lossRate: { numerator: 1, denominator: 4 },
  people: 3,
  delayMinutes: { count: 3, median: 0, p95: 12, net: 9, positive: 12 },
};

export const FOOTPRINT = {
  completedPairs: 3,
  quantifiedPairs: 2,
  total: { before: 600, after: 1100, change: 500 },
  q1: { before: 400, after: 900 },
  q3: { before: 200, after: 200 },
  /** The shuttle as a whole. Never added to the shares. */
  vehicle: 1800,
};
