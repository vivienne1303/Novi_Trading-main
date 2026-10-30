import * as classic from '@swig-wallet/classic';
// SDK 2.2 publishes `main` as CJS while its type declarations expose ESM names.
// Normalize the namespace for both Node's ESM loader and tsx.
export const swigSdk: typeof classic =
  (classic as unknown as { default?: typeof classic }).default ?? classic;
