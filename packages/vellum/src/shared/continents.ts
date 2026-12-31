// Map a locale to a continent code (one of "AS", "EU", "AF", "NA", "SA",
// "OC", "AN") using its CLDR-likely region. Returns null when neither the
// runtime nor the country data can produce a region. Continent data comes
// from the `countries-list` npm package — externally maintained, not
// hardcoded in this codebase.

import { countries } from "countries-list";

export type ContinentCode = "AF" | "AN" | "AS" | "EU" | "NA" | "OC" | "SA";

export function localeContinent(code: string): ContinentCode | null {
  let region: string | undefined;
  try {
    region = new Intl.Locale(code).maximize().region ?? undefined;
  } catch {
    return null;
  }
  if (!region) return null;
  const country = (countries as Record<string, { continent?: string }>)[region];
  return (country?.continent as ContinentCode | undefined) ?? null;
}
