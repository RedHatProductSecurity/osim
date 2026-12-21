/**
 * CRA (Cyber Resilience Act) / SRP (Single Reporting Platform) related constants
 */

/**
 * EU member state codes with their full country names
 * Note: Use 'EL' for Greece (not 'GR')
 */
export const EU_MEMBER_STATES: Record<string, string> = {
  AT: 'Austria',
  BE: 'Belgium',
  BG: 'Bulgaria',
  CY: 'Cyprus',
  CZ: 'Czech Republic',
  DE: 'Germany',
  DK: 'Denmark',
  EE: 'Estonia',
  EL: 'Greece',
  ES: 'Spain',
  FI: 'Finland',
  FR: 'France',
  HR: 'Croatia',
  HU: 'Hungary',
  IE: 'Ireland',
  IT: 'Italy',
  LT: 'Lithuania',
  LU: 'Luxembourg',
  LV: 'Latvia',
  MT: 'Malta',
  NL: 'Netherlands',
  PL: 'Poland',
  PT: 'Portugal',
  RO: 'Romania',
  SE: 'Sweden',
  SI: 'Slovenia',
  SK: 'Slovakia',
};

/**
 * Array of EU member state codes (derived from EU_MEMBER_STATES keys)
 */
export const EU_STATE_CODES = Object.keys(EU_MEMBER_STATES) as string[];

/**
 * Normalize EU member state codes array:
 * - Filter valid codes only
 * - Remove duplicates
 * - Sort alphabetically
 */
export function normalizeEUStateCodes(codes: string[]): string[] {
  const validCodes = codes.filter(code => EU_STATE_CODES.includes(code));
  const uniqueCodes = [...new Set(validCodes)];
  return uniqueCodes.sort();
}
