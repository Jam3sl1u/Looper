import { agentOutputSchemas } from '@reviewloop/contracts';
import { describe, expect, it } from 'vitest';
import { toStrictSchema } from '../src/index.js';

describe('toStrictSchema', () => {
  it('moves limits into the description', () => {
    expect(
      toStrictSchema({
        $schema: 'x',
        type: 'object',
        properties: {
          version: { type: 'string', const: '1.0' },
          names: { type: 'array', maxItems: 3, items: { type: 'string', minLength: 1 } },
          line: { anyOf: [{ type: 'integer', exclusiveMinimum: 0 }, { type: 'null' }] },
          size: { type: 'integer', maximum: Number.MAX_SAFE_INTEGER, description: 'In bytes' },
          key: { type: 'string', pattern: '^\\$&$', description: 'A key' },
        },
        required: ['version'],
        additionalProperties: false,
      }),
    ).toEqual({
      type: 'object',
      properties: {
        version: { type: 'string', enum: ['1.0'] },
        names: {
          type: 'array',
          description: 'at most 3 items',
          items: { type: 'string', description: 'at least 1 characters' },
        },
        line: {
          anyOf: [{ type: 'integer', description: 'greater than 0' }, { type: 'null' }],
        },
        size: { type: 'integer', description: 'In bytes' },
        key: { type: 'string', description: 'A key. must match the regular expression ^\\$&$' },
      },
      required: ['version'],
      additionalProperties: false,
    });
  });

  it('refuses a keyword it does not know', () => {
    expect(() => toStrictSchema({ allOf: [] })).toThrow('allOf');
  });

  // Rules from OpenAI's guide to structured outputs.
  it.each(Object.entries(agentOutputSchemas))('makes %s fit strict mode', (_, schema) => {
    const visit = (node: Record<string, unknown>, depth: number): void => {
      expect(depth).toBeLessThanOrEqual(10);
      if (node['type'] === 'object') {
        const properties = node['properties'] as Record<string, Record<string, unknown>>;
        expect(node['additionalProperties']).toBe(false);
        expect(node['required']).toEqual(Object.keys(properties));
        for (const property of Object.values(properties)) visit(property, depth + 1);
      }
      if (node['items']) visit(node['items'] as Record<string, unknown>, depth + 1);
      for (const option of (node['anyOf'] ?? []) as Record<string, unknown>[]) visit(option, depth);
    };
    const strict = toStrictSchema(schema);
    expect(strict['type']).toBe('object');
    visit(strict, 1);
  });
});
