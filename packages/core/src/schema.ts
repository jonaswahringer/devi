import type { Devi, DeviEntry } from "./devi.ts";
import { warnInDevelopment } from "./development.ts";

/**
 * Describes a value, so devi can tell whether a stored one still has the shape the app expects.
 *
 * Schemas of Zod, Valibot, ArkType and others fit, because they follow https://standardschema.dev.
 * This is the part of that standard that devi needs. The standard allows checks that wait for something,
 * but devi does not: they would hold up the request, and a stored value should be judged by its shape alone.
 */
export interface Schema<T = unknown> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => SchemaResult<T> | Promise<SchemaResult<T>>;
  };
}

type SchemaResult<T> =
  | { readonly value: T; readonly issues?: undefined }
  | { readonly issues: readonly { readonly message: string }[] };

/**
 * Like `devi.get`, but an entry that does not fit the schema counts as missing. The value is the one
 * the schema returns, because a schema may convert values or fill in defaults.
 */
export async function getMatching<T>(
  devi: Devi,
  key: string,
  schema: Schema<T> | undefined,
): Promise<DeviEntry<T> | undefined> {
  const entry = await devi.get<T>(key);
  if (!entry || !schema) return entry;
  const result = validate(schema, entry.value);
  return result.issues ? undefined : { ...entry, value: result.value };
}

function validate<T>(schema: Schema<T>, value: unknown): SchemaResult<T> {
  const result = schema["~standard"].validate(value);
  if (!(result instanceof Promise)) return result;
  result.catch(() => {});
  throw new Error(
    "The schema did not answer at once. devi does not support asynchronous checks. " +
      "With Zod, a check that throws an error has the same effect.",
  );
}

/**
 * A value can fit its schema when it arrives and not when it is read back: JSON turns a `Date` into
 * text, for example. Then the cache would never be used, and nobody would notice.
 */
export async function warnIfNeverMatching(
  devi: Devi,
  key: string,
  schema: Schema,
): Promise<void> {
  const entry = await devi.get(key);
  if (!entry || !validate(schema, entry.value).issues) return;
  warnInDevelopment(
    `schema ${key}`,
    `The value of "${key}" does not fit its schema any more once it is stored, so it is never shown ` +
      "from the cache. A schema has to describe the value after JSON: for example, dates are text there.",
  );
}
