/**
 * Household car resource reconciliation, transactional tour commitment and invariant verification
 * (WP 07 / Section 7 step 5 / Fixture D).
 *
 * Pure engine module: no React, no MapLibre, no mutation of baseline state.
 *
 * Guarantees:
 * - Deterministic processing order: sorted by `(householdId, personId, tourId)` in both runs.
 * - Transactional whole-tour commit: if any leg fails, or a car is double-booked, parked elsewhere,
 *   or would not be returned for a required return leg, every tentative reservation for that tour
 *   is rolled back with zero leakage.
 * - One active state per resident at every instant.
 * - Paired `ResourceDelta` records per household vehicle.
 */
import type { SolverCoverage } from "./transit";

export type PrimaryMode = "rail" | "car" | "walk" | "none";

export type HouseholdCar = {
  readonly carId: string;
  readonly householdId: string;
  readonly homeZone: string;
};

export type CarReservation = {
  readonly carId: string;
  readonly householdId: string;
  readonly personId: number;
  readonly tourId: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly originZone: string;
  readonly returnZone: string;
};

export type TourCandidatePlan = {
  readonly planId: string;
  readonly mode: Exclude<PrimaryMode, "none">;
  readonly startMs: number;
  readonly endMs: number;
  readonly originZone: string;
  readonly destinationZone: string;
  /** Zone where the car is left at the end of the tour (defaults to `originZone` for round trips). */
  readonly returnZone?: string;
  readonly requiresCar?: boolean;
  /** When true, rejects any car plan that does not return the vehicle to its `homeZone`. */
  readonly requiresReturnToHome?: boolean;
  /** Optional explicit car reservation window (defaults to `[startMs, endMs)`). */
  readonly carStartMs?: number;
  readonly carEndMs?: number;
  /** Set `false` to represent a mid-tour leg failure (e.g. broken return leg) triggering rollback. */
  readonly allLegsFeasible?: boolean;
  /** Lower score is preferred; identical scoring rules in baseline and scenario. */
  readonly score: number;
};

export type MemberTourRequest = {
  readonly householdId: string;
  readonly personId: number;
  readonly tourId: string;
  readonly candidates: readonly TourCandidatePlan[];
  readonly coverage: SolverCoverage;
};

export type ResourceConflictReason =
  | "car_overlap"
  | "car_location_mismatch"
  | "missing_return_to_home"
  | "tour_leg_failed_rollback"
  | "person_overlap";

export type ResourceConflict = {
  readonly carId: string | null;
  readonly householdId: string;
  readonly personId: number;
  readonly tourId: string;
  readonly planId: string;
  readonly reason: ResourceConflictReason;
  readonly conflictingPersonId?: number;
  readonly detail: string;
};

export type TourCommitOutcome = {
  readonly householdId: string;
  readonly personId: number;
  readonly tourId: string;
  readonly status: "committed" | "infeasible" | "unresolved";
  readonly selectedPlan: TourCandidatePlan | null;
  readonly reservation: CarReservation | null;
  readonly conflicts: readonly ResourceConflict[];
  readonly coverage: SolverCoverage;
};

export type HouseholdReconciliationResult = {
  readonly outcomes: readonly TourCommitOutcome[];
  readonly reservations: readonly CarReservation[];
  readonly conflicts: readonly ResourceConflict[];
};

export type ResourceDelta = {
  readonly householdId: string;
  readonly carId: string;
  readonly homeZone: string;
  readonly baselineReservations: readonly CarReservation[];
  readonly scenarioReservations: readonly CarReservation[];
  readonly conflicts: readonly ResourceConflict[];
  readonly changed: boolean;
};

/**
 * Reconciles every tour across all households in deterministic `(householdId, personId, tourId)`
 * order, committing whole tours and car reservations transactionally and rolling back rejected
 * tentative reservations without leakage.
 */
export function reconcileHouseholds(
  cars: readonly HouseholdCar[],
  tours: readonly MemberTourRequest[],
): HouseholdReconciliationResult {
  const carsByHousehold = new Map<string, HouseholdCar[]>();
  for (const car of cars) {
    let list = carsByHousehold.get(car.householdId);
    if (!list) {
      list = [];
      carsByHousehold.set(car.householdId, list);
    }
    list.push(car);
  }
  for (const list of carsByHousehold.values()) {
    list.sort((a, b) => a.carId.localeCompare(b.carId));
  }

  const orderedTours = [...tours].sort(
    (a, b) =>
      a.householdId.localeCompare(b.householdId) ||
      a.personId - b.personId ||
      a.tourId.localeCompare(b.tourId),
  );

  // Committed state (only mutated upon full transactional validation).
  const committedByCar = new Map<string, CarReservation[]>();
  const committedByPerson = new Map<number, { startMs: number; endMs: number; tourId: string }[]>();
  const allReservations: CarReservation[] = [];
  const allConflicts: ResourceConflict[] = [];
  const outcomes: TourCommitOutcome[] = [];

  for (const req of orderedTours) {
    const sortedCandidates = [...req.candidates].sort(
      (a, b) =>
        a.score - b.score ||
        a.endMs - b.endMs ||
        a.startMs - b.startMs ||
        a.planId.localeCompare(b.planId),
    );

    const householdCars = carsByHousehold.get(req.householdId) ?? [];
    const tourConflicts: ResourceConflict[] = [];
    let chosenPlan: TourCandidatePlan | null = null;
    let chosenReservation: CarReservation | null = null;

    for (const candidate of sortedCandidates) {
      // 1. Check single-active-state invariant for this resident.
      const personBusy = committedByPerson.get(req.personId) ?? [];
      const personOverlap = personBusy.find((slot) =>
        intervalsOverlap(slot.startMs, slot.endMs, candidate.startMs, candidate.endMs),
      );
      if (personOverlap) {
        tourConflicts.push({
          carId: null,
          householdId: req.householdId,
          personId: req.personId,
          tourId: req.tourId,
          planId: candidate.planId,
          reason: "person_overlap",
          detail: `Overlaps existing committed tour "${personOverlap.tourId}" for person ${req.personId}`,
        });
        continue;
      }

      const needsCar = candidate.requiresCar ?? candidate.mode === "car";
      if (!needsCar) {
        if (candidate.allLegsFeasible === false) {
          tourConflicts.push({
            carId: null,
            householdId: req.householdId,
            personId: req.personId,
            tourId: req.tourId,
            planId: candidate.planId,
            reason: "tour_leg_failed_rollback",
            detail: `Tour "${req.tourId}" failed mid-tour validation and was rolled back`,
          });
          continue;
        }
        chosenPlan = candidate;
        break;
      }

      // 2. Try to reserve an eligible household car transactionally.
      const resStart = candidate.carStartMs ?? candidate.startMs;
      const resEnd = candidate.carEndMs ?? candidate.endMs;
      const returnZone = candidate.returnZone ?? candidate.originZone;

      let tentativeCar: CarReservation | null = null;
      const carFailureReasons: ResourceConflict[] = [];

      for (const car of householdCars) {
        if (candidate.requiresReturnToHome !== false && returnZone !== car.homeZone) {
          carFailureReasons.push({
            carId: car.carId,
            householdId: req.householdId,
            personId: req.personId,
            tourId: req.tourId,
            planId: candidate.planId,
            reason: "missing_return_to_home",
            detail: `Outward car trip ends in "${returnZone}" instead of returning "${car.carId}" to home zone "${car.homeZone}"`,
          });
          continue;
        }

        const existing = committedByCar.get(car.carId) ?? [];
        const clash = existing.find((r) => intervalsOverlap(r.startMs, r.endMs, resStart, resEnd));
        if (clash) {
          carFailureReasons.push({
            carId: car.carId,
            householdId: req.householdId,
            personId: req.personId,
            tourId: req.tourId,
            planId: candidate.planId,
            reason: "car_overlap",
            conflictingPersonId: clash.personId,
            detail: `Car "${car.carId}" is already reserved by person ${clash.personId} during this window`,
          });
          continue;
        }

        // Check location continuity with surrounding reservations on the same car.
        const locationError = checkLocationContinuity(car, existing, {
          startMs: resStart,
          endMs: resEnd,
          originZone: candidate.originZone,
          returnZone,
        });
        if (locationError) {
          carFailureReasons.push({
            carId: car.carId,
            householdId: req.householdId,
            personId: req.personId,
            tourId: req.tourId,
            planId: candidate.planId,
            reason: "car_location_mismatch",
            detail: locationError,
          });
          continue;
        }

        // Transactional check: verify all legs of the tour succeed before committing reservation.
        if (candidate.allLegsFeasible === false) {
          carFailureReasons.push({
            carId: car.carId,
            householdId: req.householdId,
            personId: req.personId,
            tourId: req.tourId,
            planId: candidate.planId,
            reason: "tour_leg_failed_rollback",
            detail: `Tentative reservation on "${car.carId}" rolled back because a dependent tour leg failed`,
          });
          continue;
        }

        tentativeCar = {
          carId: car.carId,
          householdId: req.householdId,
          personId: req.personId,
          tourId: req.tourId,
          startMs: resStart,
          endMs: resEnd,
          originZone: candidate.originZone,
          returnZone,
        };
        break;
      }

      if (tentativeCar) {
        chosenPlan = candidate;
        chosenReservation = tentativeCar;
        break;
      }

      if (householdCars.length === 0) {
        tourConflicts.push({
          carId: null,
          householdId: req.householdId,
          personId: req.personId,
          tourId: req.tourId,
          planId: candidate.planId,
          reason: "car_overlap",
          detail: `Household "${req.householdId}" has no available private vehicle`,
        });
      } else {
        tourConflicts.push(...carFailureReasons);
      }
    }

    if (chosenPlan) {
      // Commit resident active slot and (optional) car reservation atomically.
      let pSlots = committedByPerson.get(req.personId);
      if (!pSlots) {
        pSlots = [];
        committedByPerson.set(req.personId, pSlots);
      }
      pSlots.push({ startMs: chosenPlan.startMs, endMs: chosenPlan.endMs, tourId: req.tourId });

      if (chosenReservation) {
        let cSlots = committedByCar.get(chosenReservation.carId);
        if (!cSlots) {
          cSlots = [];
          committedByCar.set(chosenReservation.carId, cSlots);
        }
        cSlots.push(chosenReservation);
        cSlots.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
        allReservations.push(chosenReservation);
      }
    }

    allConflicts.push(...tourConflicts);
    const status: TourCommitOutcome["status"] = chosenPlan
      ? "committed"
      : req.coverage === "bounded_alternatives"
        ? "unresolved"
        : "infeasible";

    outcomes.push({
      householdId: req.householdId,
      personId: req.personId,
      tourId: req.tourId,
      status,
      selectedPlan: chosenPlan,
      reservation: chosenReservation,
      conflicts: tourConflicts,
      coverage: req.coverage,
    });
  }

  return {
    outcomes,
    reservations: allReservations,
    conflicts: allConflicts,
  };
}

/** Builds paired `ResourceDelta` records for every vehicle across baseline and scenario runs. */
export function buildResourceDeltas(
  cars: readonly HouseholdCar[],
  baseline: HouseholdReconciliationResult,
  scenario: HouseholdReconciliationResult,
): readonly ResourceDelta[] {
  const ordered = [...cars].sort(
    (a, b) => a.householdId.localeCompare(b.householdId) || a.carId.localeCompare(b.carId),
  );
  return ordered.map((car) => {
    const baseRes = baseline.reservations
      .filter((r) => r.carId === car.carId)
      .sort((a, b) => a.startMs - b.startMs || a.personId - b.personId);
    const scenRes = scenario.reservations
      .filter((r) => r.carId === car.carId)
      .sort((a, b) => a.startMs - b.startMs || a.personId - b.personId);
    const conflicts = scenario.conflicts.filter((c) => c.carId === car.carId);
    const changed = !sameReservationList(baseRes, scenRes);
    return {
      householdId: car.householdId,
      carId: car.carId,
      homeZone: car.homeZone,
      baselineReservations: baseRes,
      scenarioReservations: scenRes,
      conflicts,
      changed,
    };
  });
}

/**
 * Verifies the household car ledger invariants: zero overlapping reservations on any car and
 * full location continuity from `homeZone`. Returns a list of violations (empty = valid).
 */
export function verifyCarLedgerConsistency(
  cars: readonly HouseholdCar[],
  reservations: readonly CarReservation[],
): readonly string[] {
  const violations: string[] = [];
  const carMap = new Map(cars.map((c) => [c.carId, c]));
  const byCar = new Map<string, CarReservation[]>();

  for (const r of reservations) {
    if (!carMap.has(r.carId)) {
      violations.push(`Reservation references unknown car "${r.carId}"`);
      continue;
    }
    if (r.endMs < r.startMs) {
      violations.push(`Reservation on "${r.carId}" has endMs < startMs`);
    }
    let list = byCar.get(r.carId);
    if (!list) {
      list = [];
      byCar.set(r.carId, list);
    }
    list.push(r);
  }

  for (const [carId, list] of byCar) {
    const car = carMap.get(carId)!;
    list.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    let currentZone = car.homeZone;
    for (let i = 0; i < list.length; i++) {
      const r = list[i]!;
      if (i > 0 && r.startMs < list[i - 1]!.endMs) {
        violations.push(
          `Car "${carId}" double-booked between person ${list[i - 1]!.personId} and person ${r.personId}`,
        );
      }
      if (r.originZone !== currentZone) {
        violations.push(
          `Car "${carId}" needed in "${r.originZone}" by person ${r.personId}, but parked in "${currentZone}"`,
        );
      }
      currentZone = r.returnZone;
    }
  }
  return violations;
}

/**
 * Verifies every resident has at most one active committed tour at any instant.
 * Returns a list of violations (empty = valid).
 */
export function verifySingleActiveState(outcomes: readonly TourCommitOutcome[]): readonly string[] {
  const violations: string[] = [];
  const byPerson = new Map<number, TourCommitOutcome[]>();
  for (const outcome of outcomes) {
    if (!outcome.selectedPlan) continue;
    let list = byPerson.get(outcome.personId);
    if (!list) {
      list = [];
      byPerson.set(outcome.personId, list);
    }
    list.push(outcome);
  }
  for (const [personId, list] of byPerson) {
    list.sort((a, b) => a.selectedPlan!.startMs - b.selectedPlan!.startMs);
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]!.selectedPlan!;
      const curr = list[i]!.selectedPlan!;
      if (curr.startMs < prev.endMs) {
        violations.push(
          `Person ${personId} has overlapping tours "${list[i - 1]!.tourId}" and "${list[i]!.tourId}"`,
        );
      }
    }
  }
  return violations;
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function checkLocationContinuity(
  car: HouseholdCar,
  existing: readonly CarReservation[],
  next: { startMs: number; endMs: number; originZone: string; returnZone: string },
): string | null {
  const sorted = [...existing].sort((a, b) => a.startMs - b.startMs);
  let prevZone = car.homeZone;
  let successor: CarReservation | null = null;
  for (const r of sorted) {
    if (r.endMs <= next.startMs) {
      prevZone = r.returnZone;
    } else if (r.startMs >= next.endMs) {
      successor = r;
      break;
    }
  }
  if (next.originZone !== prevZone) {
    return `Car "${car.carId}" is parked in "${prevZone}", not "${next.originZone}"`;
  }
  if (successor && next.returnZone !== successor.originZone) {
    return `Leaving "${car.carId}" in "${next.returnZone}" breaks subsequent reservation starting in "${successor.originZone}"`;
  }
  return null;
}

function sameReservationList(a: readonly CarReservation[], b: readonly CarReservation[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (
      x.carId !== y.carId ||
      x.personId !== y.personId ||
      x.tourId !== y.tourId ||
      x.startMs !== y.startMs ||
      x.endMs !== y.endMs ||
      x.originZone !== y.originZone ||
      x.returnZone !== y.returnZone
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Monotonic request guard for asynchronous / worker scenario runs:
 * ensures out-of-order responses are ignored and `invalidate()` cancels all in-flight runs.
 */
export type RunGuard = {
  begin: () => number;
  isCurrent: (token: number) => boolean;
  invalidate: () => void;
  currentToken: () => number;
};

export function createRunGuard(): RunGuard {
  let latest = 0;
  return {
    begin: () => {
      latest += 1;
      return latest;
    },
    isCurrent: (token: number) => token === latest,
    invalidate: () => {
      latest += 1;
    },
    currentToken: () => latest,
  };
}
