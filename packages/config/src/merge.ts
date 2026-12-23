type Layer = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Layer =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Puts `over` on top of `base`: objects merge by key; scalars and arrays replace.
 * Both must be validated already, which is what keeps keys such as `__proto__` out.
 */
export function merge(base: Layer, over: Layer): Layer {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) continue;
    const below = result[key];
    result[key] = isObject(below) && isObject(value) ? merge(below, value) : value;
  }
  // `requestedModel` labels `model`. If only the model changes, the old label would be wrong.
  if (over['model'] !== undefined && over['requestedModel'] === undefined) {
    result['requestedModel'] = over['model'];
  }
  return result;
}
