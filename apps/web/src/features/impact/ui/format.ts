import { formatCount } from "../../../domain/format";

const minus = (text: string) => text.replace("-", "−");

/** With a sign for changes, so that direction never depends on colour. */
export function signed(value: number, text: (value: number) => string = formatCount): string {
  const rounded = minus(text(value));
  return value > 0 && rounded !== "0" ? `+${rounded}` : rounded;
}

export const minutes = (seconds: number): string => minus(formatCount(Math.round(seconds / 60)));

const threeDecimals = new Intl.NumberFormat("en-CH", {
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
});
const oneDigit = new Intl.NumberFormat("en-CH", { maximumSignificantDigits: 1 });
/** Grams inside, kilograms on the page. A small number keeps a digit, so that it never reads as 0. */
export function kilograms(grams: number): string {
  // Sums of the same legs in another order differ in the last bits.
  if (Math.abs(grams) < 1e-6) return "0";
  return minus((Math.abs(grams) < 0.5 ? oneDigit : threeDecimals).format(grams / 1000));
}

export const kilometres = (metres: number): string =>
  new Intl.NumberFormat("en-CH", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
    metres / 1000,
  );

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${formatCount(count)} ${count === 1 ? one : many}`;
