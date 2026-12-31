// Manifest of engine modules shared between the client shell and repo React
// components (written by scripts/vite-engine.ts and read by src/build/assets.ts).

export interface EngineManifest {
  // By specifier: the module's file, then the files it imports, directly or
  // not, all under the client build's directory.
  modules: Record<string, string[]>;
  // The loaders' file and the files it imports.
  loaders: string[];
  // The specifiers of the modules with a default export: the CommonJS
  // packages', which a CommonJS require() gets (src/build/react.ts).
  defaults: string[];
}
