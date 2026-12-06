import roads from './roads.json';

// OSRM / OpenStreetMap car routes. The bundled directed links were checked
// step-by-step for driving mode, then simplified to 13 m for this map scale.
export function decodeRoad(encoded) {
  let cursor = 0, lon = 0, lat = 0;
  function delta() {
    let digit, value = 0, shift = 0;
    do {
      digit = encoded.charCodeAt(cursor++) - 63;
      value |= (digit & 31) << shift;
      shift += 5;
    } while (digit >= 32);
    return (value & 1) ? ~(value >> 1) : value >> 1;
  }
  const points = [];
  while (cursor < encoded.length) {
    lon += delta(); lat += delta();
    points.push([lon / 1e5, lat / 1e5]);
  }
  return points;
}

export function distance(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((a[1] - b[1]) * rad / 2) ** 2 +
    Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin((a[0] - b[0]) * rad / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function roadPath(points) {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i-1] + distance(points[i-1], points[i]));
  const length = lengths.at(-1);
  return { length, sample(meters) {
    const d = Math.max(0, Math.min(length, meters));
    let low = 0, high = points.length - 1;
    while (low + 1 < high) {
      const mid = (low + high) >> 1;
      if (lengths[mid] <= d) low = mid;
      else high = mid;
    }
    const t = (d - lengths[low]) / (lengths[high] - lengths[low] || 1);
    return points[low].map((value, axis) => value + (points[high][axis] - value) * t);
  }};
}

export const choose = items => items[Math.floor(Math.random() * items.length)];

export function makeRoadNetwork(places) {
  const edges = new Map();
  const junctions = new Map();
  function add(from, to, time, points) {
    junctions.set(from, junctions.get(from) || points[0]);
    junctions.set(to, junctions.get(to) || points.at(-1));
    if (!edges.has(from)) edges.set(from, new Map());
    edges.get(from).set(to, { to, time, points });
  }
  for (const [from, to, time, line] of roads) {
    if (places.has(from) && places.has(to)) add(from, to, time, decodeRoad(line));
  }
  // Dijkstra uses driving time and respects one-way streets in the cached legs.
  function pathsFrom(start) {
    const paths = new Map([[start, { time: 0, legs: [] }]]);
    const pending = new Set([start]);
    while (pending.size) {
      const here = [...pending].reduce((a,b) => paths.get(a).time < paths.get(b).time ? a : b);
      pending.delete(here);
      for (const leg of edges.get(here)?.values() || []) {
        const time = paths.get(here).time + leg.time;
        if (time >= (paths.get(leg.to)?.time ?? Infinity)) continue;
        paths.set(leg.to, { time, legs: [...paths.get(here).legs, leg] });
        pending.add(leg.to);
      }
    }
    paths.delete(start);
    return paths;
  }
  function next(start) {
    const paths = pathsFrom(start);
    const to = choose([...paths.keys()]);
    if (!to) return null;
    return { to, path: roadPath(paths.get(to).legs.flatMap(leg => leg.points)) };
  }
  const attempted = new Set();
  // Add a pair only after both directions have independent, ferry-free routes.
  // That keeps every newly added destination connected even if the service drops.
  async function expand(start) {
    const origin = places.get(start);
    const options = [...places.values()].filter(p => p.id !== start &&
      !edges.get(start)?.has(p.id) && !attempted.has(start + '/' + p.id) &&
      distance(origin.xy, p.xy) < 1400000);
    options.sort((a,b) => distance(origin.xy,a.xy) - distance(origin.xy,b.xy));
    const target = choose(options.slice(0, 7));
    if (!target) return;
    const key = start + '/' + target.id;
    attempted.add(key);
    const startPoint = junctions.get(start);
    const endPoint = junctions.get(target.id) || target.xy;
    const url = 'https://router.project-osrm.org/route/v1/driving/' +
      [startPoint, endPoint, startPoint].map(p => p.join(',')).join(';') +
      '?overview=false&steps=true&geometries=geojson&radiuses=250;250;250';
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(18000) });
      if (!response.ok) return;
      const result = await response.json();
      const legs = result.routes?.[0]?.legs;
      if (result.code !== 'Ok' || legs?.length !== 2 || !legs.every(leg =>
        leg.duration > 0 && leg.steps.length && leg.steps.every(step =>
          step.mode === 'driving' && step.geometry.type === 'LineString'))) return;
      const [outbound, inbound] = legs.map(leg => leg.steps.flatMap(step => step.geometry.coordinates));
      // Do not bridge a gap between independently snapped carriageways or riverbanks.
      if (distance(outbound[0], startPoint) > 5 || distance(inbound.at(-1), startPoint) > 5 ||
          distance(outbound.at(-1), inbound[0]) > 5 ||
          (junctions.has(target.id) && distance(outbound.at(-1), endPoint) > 5)) return;
      add(start, target.id, legs[0].duration, outbound);
      add(target.id, start, legs[1].duration, inbound);
    } catch { attempted.delete(key); } // Keep driving the bundled network.
  }
  return { next, expand };
}
