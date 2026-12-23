import { z } from 'zod';

export const SCHEMA_VERSION = '1.0';
export const SchemaVersion = z.literal(SCHEMA_VERSION);
