const integer = new Intl.NumberFormat("en-CH", { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat("en-CH", { maximumFractionDigits: 1 });
const twoDecimals = new Intl.NumberFormat("en-CH", { maximumFractionDigits: 2 });
const longDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

export const formatCount = (value: number): string => integer.format(value);

/** Areas and lengths: more decimals for small values, so that 0.02 never reads as 0. */
export const formatMeasure = (value: number): string =>
  (value < 1 ? twoDecimals : value < 100 ? oneDecimal : integer).format(value);

/** `2024-12-31` → `31 December 2024` */
export const formatDate = (iso: string): string => longDate.format(new Date(`${iso}T00:00:00Z`));

export const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
