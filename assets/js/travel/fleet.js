import aircraft from '../../models/travel/airliner.glb';
import suv from '../../models/travel/suv.glb';
import { choose, makeRoadNetwork } from './routing.js';

export function createFleet(C, viewer, places) {
  const { globe } = viewer.scene;
  const all = [...places.values()];
  const roadNetwork = makeRoadNetwork(places);
  const rad = C.Math.toRadians;
  const coordinate = (p) => C.Cartographic.fromDegrees(...p.xy);
  function model(id, uri, size) {
    return viewer.entities.add({
      id, model: { uri, minimumPixelSize: size, imageBasedLightingFactor: new C.Cartesian2(1, 1) },
      position: new C.ConstantPositionProperty(C.Cartesian3.ZERO),
      orientation: new C.ConstantProperty(C.Quaternion.IDENTITY)
    });
  }
  function flight(from, to) {
    const line = new C.EllipsoidGeodesic(coordinate(from), coordinate(to));
    return { to, line, duration: 22 + line.surfaceDistance / 125000 };
  }
  const seeds = ['morocco','norway','china','japan','bahamas','egypt','spain','uzbekistan'];
  const planes = seeds.map((id, i) => {
    const start = places.get(id) || all[i % all.length];
    const route = flight(start, choose(all.filter(p => p !== start)));
    return { model: model('flight-' + (i+1), aircraft, 29), route, t: (i + 0.5) / seeds.length };
  });
  const truck = model('road-trip', suv, 21);
  let stop = 'luxembourg', drive = roadNetwork.next(stop), meters = 0, activeTime = 0, nextLookup = 3;
  let looking = false;
  const truckPoint = new C.Cartographic();
  const ellipsoid = globe.ellipsoid;
  const a = new C.Cartesian3(), b = new C.Cartesian3(), direction = new C.Cartesian3();
  const matrix = new C.Matrix3(), quat = new C.Quaternion();
  function orient(entity, here, ahead) {
    ellipsoid.cartographicToCartesian(here, a);
    ellipsoid.cartographicToCartesian(ahead, b);
    C.Cartesian3.subtract(b, a, direction);
    if (C.Cartesian3.magnitudeSquared(direction) > .001) {
      C.Cartesian3.normalize(direction, direction);
      C.Transforms.rotationMatrixFromPositionVelocity(a, direction, ellipsoid, matrix);
      entity.orientation.setValue(C.Quaternion.fromRotationMatrix(matrix, quat));
    }
    entity.position.setValue(a);
  }
  const p = new C.Cartographic(), q = new C.Cartographic();
  function update(dt) {
    activeTime += dt;
    for (const plane of planes) {
      plane.t += dt / plane.route.duration;
      if (plane.t >= 1) {
        const start = plane.route.to;
        plane.route = flight(start, choose(all.filter(d => d !== start)));
        plane.t = 0;
      }
      const { line } = plane.route;
      line.interpolateUsingFraction(plane.t, p);
      line.interpolateUsingFraction(plane.t + 0.00005, q);
      // Actual metre heights. Minimum screen size keeps the models legible from orbit.
      p.height = q.height = Math.max(10800, (globe.getHeight(p) || 0) + 1800);
      orient(plane.model, p, q);
    }
    if (!drive) return;
    if (activeTime >= nextLookup && !looking) {
      nextLookup = activeTime + 65;
      looking = true;
      roadNetwork.expand(drive.to).finally(() => { looking = false; });
    }
    meters += dt * drive.path.length / Math.max(40, Math.min(120, drive.path.length / 900));
    if (meters >= drive.path.length) {
      stop = drive.to; drive = roadNetwork.next(stop); meters = 0;
      if (!drive) return;
    }
    function at(d, out) {
      const [lon,lat] = drive.path.sample(d);
      out.longitude = rad(lon); out.latitude = rad(lat);
      out.height = (globe.getHeight(out) || 0) + 0.5;
    }
    at(meters, truckPoint);
    at(Math.min(drive.path.length, meters + 12), q);
    orient(truck, truckPoint, q);
  }
  update(0);
  return { update, truckPoint };
}
