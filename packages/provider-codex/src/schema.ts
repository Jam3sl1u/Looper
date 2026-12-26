type Json = unknown;
type Schema = Record<string, Json>;

/** What OpenAI's strict mode accepts. Everything else becomes part of the description. */
const KEPT = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'anyOf',
  'enum',
  'description',
]);
const WORDS: Readonly<Record<string, string>> = {
  minLength: 'at least % characters',
  maxLength: 'at most % characters',
  minItems: 'at least % items',
  maxItems: 'at most % items',
  minimum: 'at least %',
  exclusiveMinimum: 'greater than %',
  maximum: 'at most %',
  pattern: 'must match the regular expression %',
};
// Says nothing to a model.
const isTrivial = (key: string, value: Json): boolean =>
  key === '$schema' || (key === 'maximum' && value === Number.MAX_SAFE_INTEGER);

const isObject = (value: Json): value is Schema =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reduces a schema to what strict mode accepts. Limits move into the description, and the engine
 * still enforces them. Fails on a keyword it does not know, because dropping it silently would
 * change what the agent is asked for.
 */
export function toStrictSchema(schema: Schema): Schema {
  const result: Schema = {};
  const notes: string[] = [];
  for (const [key, value] of Object.entries(schema)) {
    if (isTrivial(key, value)) continue;
    if (key === 'const') result['enum'] = [value];
    else if (WORDS[key] !== undefined) notes.push(WORDS[key].replace('%', () => String(value)));
    else if (!KEPT.has(key)) throw new Error(`the schema keyword "${key}" is not supported`);
    else if (key === 'properties' && isObject(value)) {
      result[key] = Object.fromEntries(
        Object.entries(value).map(([name, property]) => [name, toStrictSchema(property as Schema)]),
      );
    } else if (key === 'items') result[key] = toStrictSchema(value as Schema);
    else if (key === 'anyOf') result[key] = (value as Schema[]).map(toStrictSchema);
    else result[key] = value;
  }
  if (notes.length > 0) {
    const own = result['description'];
    result['description'] = [...(typeof own === 'string' ? [own] : []), notes.join(', ')].join(
      '. ',
    );
  }
  return result;
}
