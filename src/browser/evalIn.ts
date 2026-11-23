import type { Page } from 'playwright';

/**
 * page.evaluate() for functions defined in this codebase. tsx/esbuild may inject a
 * `__name(...)` helper into transpiled functions, which does not exist in the page;
 * this shadows it locally (no global is added to the page).
 */
export function evalIn<A, R>(page: Page, fn: (arg: A) => R, arg: A): Promise<Awaited<R>> {
  const src = `(() => { const __name = (f) => f; return (${fn.toString()})(${JSON.stringify(arg)}); })()`;
  return page.evaluate(src) as Promise<Awaited<R>>;
}
