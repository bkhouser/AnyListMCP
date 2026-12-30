const digits = String.raw`\p{Nd}+`;
const vulgar = '[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]';
const slashFraction = String.raw`${digits}\s*[/⁄]\s*${digits}|[⁰¹²³⁴⁵⁶⁷⁸⁹]+⁄[₀₁₂₃₄₅₆₇₈₉]+`;
const decimal = String.raw`(?:${digits}(?:[.,]${digits})?|[.,]${digits})`;
const amount = String.raw`(?:${digits}\s*(?:[-‑]\s*)?(?:${slashFraction}|${vulgar})|${slashFraction}|${vulgar}|${decimal})`;
const leadingAmount = new RegExp(String.raw`^(${amount}(?:\s*(?:[-–—]|\bto\b)\s*${amount})?)\s*(.*)$`, 'isu');
const legacyAmount = /^(?:\d+(?:\.\d+)?|\.\d+|\d*[¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])$/u;

export function encodeQuantity(value) {
  const rawQuantity = value.trim();
  if (!rawQuantity) return { quantityPb: {} };

  const match = leadingAmount.exec(rawQuantity);
  if (!match) return { quantityPb: { rawQuantity } };

  const [, numericAmount, unit] = match;
  const quantityPb = { amount: numericAmount, ...(unit ? { unit } : {}), rawQuantity };
  // The legacy field supports plain counts and the two older weight units.
  const legacyUnit = /^(?:lb\.?s?\.?|pounds?)$/i.test(unit) ? 'lb'
    : /^(?:kgs?\.?|kilograms?)$/i.test(unit) ? 'kg' : '';
  if (legacyAmount.test(numericAmount) && (!unit || legacyUnit)) {
    return { quantityPb, deprecatedQuantity: legacyUnit ? `${numericAmount} ${legacyUnit}` : numericAmount };
  }
  return { quantityPb };
}

export function quantityMatches(item, fields) {
  if (!item) return false;
  const expected = fields.quantityPb;
  const actual = item.quantityPb;
  const equal = ['amount', 'unit', 'rawQuantity'].every((key) => (actual?.[key] ?? '') === (expected[key] ?? ''));
  // A stale legacy value can still appear in clients after clearing the modern field.
  return equal && (Boolean(expected.rawQuantity) || !item.deprecatedQuantity);
}
