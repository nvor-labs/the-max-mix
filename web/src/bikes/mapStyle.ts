// The Bikes tab's map, drawn like a theme park's map of a toy town: a cream ground, bold green parks and blue water
// each inked round with a darker line, and only the real streets, as fat white roads with a dark edge. No paths, no
// service roads, no tunnels and no buildings. The labels are the parks' and the water's names, and sparse street names
// along the roads: kept well apart, so where streets run close together only some are named, the big roads first.
// Hand-written over the layers of Protomaps' basemap (schema version 4: earth, landuse, water, roads, pois), which
// countdown-server cuts round each kiosk's position. Its one font's glyphs are the app's own (web/public/map/fonts), so
// the map asks nothing of anyone but our servers.

import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from '@maplibre/maplibre-gl-style-spec';

/** The one font the labels are set in, whose glyphs web/public/map/fonts has for Latin scripts. */
export const MAP_FONT = 'Noto Sans Medium';
/** The source the layers read: the kiosk's map extract, as a PMTiles archive. */
export const MAP_SOURCE = 'protomaps';

const GROUND = '#f2ead6';
const PARK = '#7fcb57';
const PARK_EDGE = '#3f8a2c';
const PARK_LABEL = '#2a5e1c';
const WATER = '#3aa6ec';
const WATER_EDGE = '#1c6aab';
const WATER_LABEL = '#134f82';
const ROAD = '#ffffff';
const ROAD_EDGE = '#6e6250';
const ROAD_LABEL = '#4a4032';
const LABEL_HALO = '#fffaf0';

/** The landuse kinds drawn green: parks and anything else you could sit on the grass in. */
const GREEN = [
  'park',
  'garden',
  'grass',
  'playground',
  'recreation_ground',
  'dog_park',
  'cemetery',
  'golf_course',
  'forest',
  'wood',
  'meadow',
  'nature_reserve',
  'national_park'
];
/**
 * The small roads that are streets, by their OpenStreetMap highway tag (Protomaps' kind_detail): not service roads,
 * whose kind is minor_road too, and not living streets' kind, which is other.
 */
const STREETS = ['residential', 'unclassified', 'road', 'living_street'];

const kindIn = (kinds: readonly string[]): ExpressionSpecification => ['in', ['get', 'kind'], ['literal', kinds]];
const isLine: ExpressionSpecification = ['==', ['geometry-type'], 'LineString'];
const isArea: ExpressionSpecification = ['==', ['geometry-type'], 'Polygon'];
const isPoint: ExpressionSpecification = ['==', ['geometry-type'], 'Point'];
const aboveGround: ExpressionSpecification = ['!=', ['get', 'is_tunnel'], true];
const MAJOR: ExpressionSpecification = ['all', isLine, aboveGround, kindIn(['highway', 'major_road'])];
const MINOR: ExpressionSpecification = [
  'all',
  isLine,
  aboveGround,
  ['in', ['get', 'kind_detail'], ['literal', STREETS]]
];

/** A line's width by zoom: `atSixteen` pixels at 16, growing a little slower than the ground does either side. */
const lineWidth = (atSixteen: number): ExpressionSpecification => [
  'interpolate',
  ['exponential', 1.6],
  ['zoom'],
  14,
  atSixteen / 2.5,
  16,
  atSixteen,
  18,
  atSixteen * 2.5
];
/** The width of the ink round a park or a lake, and of a road's edge each side. */
const INK = 3;

/** A rounded line of `filter`'s features in `sourceLayer`, `width` pixels wide at zoom 16. */
const line = (
  id: string,
  sourceLayer: string,
  filter: ExpressionSpecification,
  colour: string,
  width: number
): LayerSpecification => ({
  id,
  type: 'line',
  source: MAP_SOURCE,
  'source-layer': sourceLayer,
  filter,
  layout: { 'line-cap': 'round', 'line-join': 'round' },
  paint: { 'line-color': colour, 'line-width': lineWidth(width) }
});
/** A thick line with a darker edge: the edge, then the line over it. */
const inked = (
  id: string,
  sourceLayer: string,
  filter: ExpressionSpecification,
  width: number,
  colour: string,
  edge: string
): [LayerSpecification, LayerSpecification] => [
  line(`${id}-edges`, sourceLayer, filter, edge, width + 2 * INK),
  line(id, sourceLayer, filter, colour, width)
];

/** A name in the map's one font, large, on a fat halo like a sticker's. */
const label = (colour: string) => ({
  layout: {
    'text-field': ['get', 'name'] as ExpressionSpecification,
    'text-font': [MAP_FONT],
    'text-size': 17,
    'text-letter-spacing': 0.04,
    'text-max-width': 8
  },
  paint: { 'text-color': colour, 'text-halo-color': LABEL_HALO, 'text-halo-width': 3 }
});

/**
 * The streets' names, along them: small, the big roads placed before the small ones, and each name kept clear of the
 * next by a wide margin, so on a grid of close streets only every other one or so is named, and a long road is named
 * once or twice in the view rather than block by block.
 */
const STREET_NAMES: LayerSpecification = {
  id: 'street-names',
  type: 'symbol',
  source: MAP_SOURCE,
  'source-layer': 'roads',
  filter: ['all', ['any', MAJOR, MINOR], ['has', 'name']],
  layout: {
    'symbol-placement': 'line',
    'symbol-spacing': 600,
    'symbol-sort-key': ['match', ['get', 'kind'], ['highway', 'major_road'], 0, 1],
    'text-field': ['get', 'name'],
    'text-font': [MAP_FONT],
    'text-size': 13,
    'text-padding': 40,
    'text-max-angle': 30
  },
  paint: { 'text-color': ROAD_LABEL, 'text-halo-color': ROAD, 'text-halo-width': 1.5 }
};

const ROADS = [
  inked('minor-roads', 'roads', MINOR, 20, ROAD, ROAD_EDGE),
  inked('major-roads', 'roads', MAJOR, 30, ROAD, ROAD_EDGE)
];

const LAYERS: LayerSpecification[] = [
  { id: 'ground', type: 'background', paint: { 'background-color': GROUND } },
  { id: 'earth', type: 'fill', source: MAP_SOURCE, 'source-layer': 'earth', paint: { 'fill-color': GROUND } },
  {
    id: 'parks',
    type: 'fill',
    source: MAP_SOURCE,
    'source-layer': 'landuse',
    filter: kindIn(GREEN),
    paint: { 'fill-color': PARK }
  },
  {
    id: 'park-edges',
    type: 'line',
    source: MAP_SOURCE,
    'source-layer': 'landuse',
    filter: kindIn(GREEN),
    layout: { 'line-join': 'round' },
    paint: { 'line-color': PARK_EDGE, 'line-width': INK }
  },
  // Under the water's areas, so a river's line shows only where the river has no area of its own.
  ...inked('rivers', 'water', isLine, 8, WATER, WATER_EDGE),
  {
    id: 'water',
    type: 'fill',
    source: MAP_SOURCE,
    'source-layer': 'water',
    filter: isArea,
    paint: { 'fill-color': WATER }
  },
  {
    id: 'water-edges',
    type: 'line',
    source: MAP_SOURCE,
    'source-layer': 'water',
    filter: isArea,
    layout: { 'line-join': 'round' },
    paint: { 'line-color': WATER_EDGE, 'line-width': INK }
  },
  // Every road's edge before any road, so where streets meet they join into one white shape.
  ...ROADS.map(([edges]) => edges),
  ...ROADS.map(([, roads]) => roads),
  STREET_NAMES,
  {
    id: 'park-names',
    type: 'symbol',
    source: MAP_SOURCE,
    'source-layer': 'pois',
    filter: ['all', isPoint, kindIn(GREEN), ['has', 'name'], ['>=', ['zoom'], ['coalesce', ['get', 'min_zoom'], 0]]],
    ...label(PARK_LABEL)
  },
  {
    id: 'water-names',
    type: 'symbol',
    source: MAP_SOURCE,
    'source-layer': 'water',
    filter: ['all', isPoint, ['has', 'name']],
    ...label(WATER_LABEL)
  }
];

/**
 * The toy-town style over the map extract at `tiles` (read through MapLibre's pmtiles protocol), with its glyphs from
 * `glyphs`, a URL template with {fontstack} and {range}.
 */
export function toyMapStyle(tiles: string, glyphs: string): StyleSpecification {
  return {
    version: 8,
    glyphs,
    sources: {
      [MAP_SOURCE]: {
        type: 'vector',
        url: `pmtiles://${tiles}`,
        attribution: '<a href="https://protomaps.com">Protomaps</a> © OpenStreetMap'
      }
    },
    layers: LAYERS
  };
}

/** Each font's glyphs, a file per range of code points: MapLibre fills in {fontstack} and {range} itself. */
const GLYPH_FILES = '{fontstack}/{range}.pbf';

/** Where the app serves its glyphs, as the template the style names them by. */
export function glyphsUrl(): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}map/fonts/${GLYPH_FILES}`;
}
