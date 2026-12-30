import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const src = new URL('../../src/', import.meta.url);

/** Lets plain Node import the site's own TypeScript ("@/lib/…"), with any module swapped for a test one. */
export function loadSrc(mocks = {}) {
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (mocks[specifier]) return { url: mocks[specifier], shortCircuit: true };
      const fromAlias = specifier.startsWith('@/');
      const relative = specifier.startsWith('.') && context.parentURL?.startsWith(src.href);
      if (fromAlias || relative) {
        const base = fromAlias ? new URL(specifier.slice(2), src) : new URL(specifier, context.parentURL);
        for (const ending of ['', '.ts', '.tsx', '/index.ts']) {
          const url = new URL(base.href + ending);
          if (/\.(ts|tsx|mjs|js|json)$/.test(url.pathname) && existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
        }
      }
      return nextResolve(specifier, context);
    }
  });
}

/** A module made of the given source, for `loadSrc` mocks. It reads and writes `globalThis[Symbol.for(key)]` as `s`. */
export const fakeModule = (key, body) =>
  `data:text/javascript,${encodeURIComponent(`const s = globalThis[Symbol.for(${JSON.stringify(key)})] ??= {};\n${body}`)}`;
