// MapLibre's worker, which draws the map's tiles. MapLibre looks for it beside its own module, but the build bundles
// MapLibre into the app's chunks and leaves the worker behind, so the app ships the worker as an asset of its own and
// tells MapLibre where it is (setWorkerUrl).
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

/** Where the app serves MapLibre's worker. */
export const MAP_WORKER_URL = workerUrl;
