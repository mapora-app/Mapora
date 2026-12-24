/**
 * Ajv-backed validator for format v0.
 *
 * Deliberately a separate entry point from `@mapora/schema`: `packages/core`
 * imports the types and the key order, and must not acquire a validator (or its
 * dependency tree) just to describe a document. See docs/01-architecture.md.
 *
 * Note on the imports below: ajv and ajv-formats are transpiled CommonJS with
 * `exports.default`, and Node's ESM-to-CJS interop gives a default import the
 * whole `module.exports` namespace rather than that `default` property. So ajv
 * comes in by its NAMED export, and ajv-formats - which has only a default -
 * is reached through `.default`. This is real Node behaviour, not a workaround:
 * `esModuleInterop` does not apply under `module: NodeNext`.
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import addFormatsModule from 'ajv-formats';
import type { MaporaDocument } from './index.ts';
import formatV0 from '../schemas/format-v0.json' with { type: 'json' };

const addFormats = addFormatsModule.default;

export interface ValidationFailure {
  readonly path: string;
  readonly message: string;
}

export type ValidationResult =
  | { readonly ok: true; readonly document: MaporaDocument }
  | { readonly ok: false; readonly errors: readonly ValidationFailure[] };

let compiled: ValidateFunction | null = null;

function validator(): ValidateFunction {
  if (compiled !== null) return compiled;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  // Bound to a local first: TypeScript cannot narrow a module-level `let`
  // across the calls above, and the local makes the return type honest.
  const fn = ajv.compile(formatV0);
  compiled = fn;
  return fn;
}

function describe(error: ErrorObject): ValidationFailure {
  return {
    path: error.instancePath === '' ? '/' : error.instancePath,
    message: error.message ?? 'invalid',
  };
}

/** Validate a parsed value against format v0. */
export function validateDocument(value: unknown): ValidationResult {
  const validate = validator();
  if (validate(value) === true) {
    return { ok: true, document: value as MaporaDocument };
  }
  return {
    ok: false,
    errors: (validate.errors ?? []).map(describe),
  };
}

/** The raw schema, for publishing and for third-party tools. */
export const FORMAT_V0_SCHEMA: unknown = formatV0;
