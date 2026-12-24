import { createRequire } from "node:module";

/**
 * pdf-parse, a test tool, brings its own older pdfjs. Both copies keep their worker in one global and refuse a worker of
 * the other version, so the global stays empty here and each copy loads its own. The app has one copy.
 */
Object.defineProperty(globalThis, "pdfjsWorker", { configurable: true, get: () => undefined, set: () => {} });

// The same for the shape type a page is drawn with: it must come from the canvas the app draws on, not pdf-parse's.
const load = createRequire(import.meta.url);
Object.defineProperty(globalThis, "Path2D", { configurable: true, get: () => (load("@napi-rs/canvas") as { Path2D: unknown }).Path2D, set: () => {} });
