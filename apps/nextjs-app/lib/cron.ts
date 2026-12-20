const FIELD_RANGES: Array<{ min: number; max: number }> = [
  { min: 0, max: 59 }, // minute
  { min: 0, max: 23 }, // hour
  { min: 1, max: 31 }, // day of month
  { min: 1, max: 12 }, // month
  { min: 0, max: 7 }, // day of week
];

const FIELD_PATTERN = /^[\d*/,-]+$/;

function isValidField(
  field: string,
  { min, max }: { min: number; max: number },
) {
  if (!FIELD_PATTERN.test(field)) return false;

  // Validate numeric literals and step/range bounds
  const parts = field.split(",");
  for (const part of parts) {
    const [rangePart, stepPart] = part.split("/");
    if (stepPart !== undefined) {
      const step = Number(stepPart);
      if (!Number.isInteger(step) || step < 1) return false;
    }
    if (rangePart === "*" || rangePart === "") continue;
    for (const bound of rangePart.split("-")) {
      const n = Number(bound);
      if (!Number.isInteger(n) || n < min || n > max) return false;
    }
  }
  return true;
}

/**
 * Validates a standard 5-field cron expression (minute hour dom month dow).
 * pg-boss also accepts these natively, so this keeps bad input out early.
 */
export function isValidCronExpression(expression: string): boolean {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  return fields.every((field, i) => isValidField(field, FIELD_RANGES[i]));
}
