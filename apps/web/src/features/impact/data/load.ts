import { emissionRegisterSchema, type EmissionRegister } from "../../../domain/contracts";
import { load } from "../../../domain/load";

export function loadEmissionRegister(signal: AbortSignal): Promise<EmissionRegister> {
  return load("emissions.json", emissionRegisterSchema, signal);
}
