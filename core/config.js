// Налаштування ядра, які залежать від того, де воно розгорнуте.
// archiveWorkerUrl — URL libarchive worker (поруч із ним має лежати libarchive.wasm
// або worker сам знає, де його взяти).

const config = {
  archiveWorkerUrl: 'vendor/worker-bundle.js',
};

export function configure(patch = {}) {
  for (const key of Object.keys(patch)) {
    if (!(key in config)) throw new Error(`Unknown config key: ${key}`);
    if (patch[key] !== undefined) config[key] = patch[key];
  }
  return { ...config };
}

export function getConfig() {
  return { ...config };
}
