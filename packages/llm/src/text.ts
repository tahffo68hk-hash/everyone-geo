/**
 * PostgreSQL text and jsonb cannot hold U+0000, so an answer containing it could never be stored and every retry
 * would pay for the same answer again. Replace it with U+FFFD so the substitution stays visible in the evidence.
 */
export function storableText(value: string): string {
  return value.includes('\u0000') ? value.replace(/\u0000/g, '\uFFFD') : value;
}
