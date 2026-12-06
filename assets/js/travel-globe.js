import { createFleet } from './travel/fleet.js';
import { keyNotes } from './travel/notes.js';
import overview from '../images/earth-atmos-1024.jpg';

const BASE = 'https://cdn.jsdelivr.net/npm/cesium@1.128.0/Build/Cesium/';
const shell = document.querySelector('[data-travel-globe-shell]');
const stage = shell.querySelector('[data-travel-globe]');
const status = shell.querySelector('[data-status]');
const picker = shell.querySelector('[data-places]');
const panel = shell.querySelector('[data-travel-globe-panel]');
const tools = shell.querySelector('.atlas-tools');
const heightText = shell.querySelector('[data-altitude]');
const tr = (en, zh) => document.documentElement.lang.startsWith('zh') ? zh : en;
const MIN_HEIGHT = 50000;
const HOME_HEIGHT = 14400000;

async function loadEngine() {
  window.CESIUM_BASE_URL = BASE;
  const sheet = document.createElement('link');
  sheet.rel = 'stylesheet';
  sheet.href = BASE + 'Widgets/widgets.css';
  document.head.append(sheet);
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = BASE + 'Cesium.js';
    script.crossOrigin = 'anonymous';
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
  return window.Cesium;
}

async function init() {
  shell.classList.add('is-visible');
  const C = await loadEngine();
  const viewer = new C.Viewer(stage, {
    scene3DOnly: true, baseLayer: false, animation: false, timeline: false,
    geocoder: false, homeButton: false, sceneModePicker: false, baseLayerPicker: false,
    navigationHelpButton: false, fullscreenButton: false, infoBox: false,
    selectionIndicator: false, skyBox: false, shouldAnimate: false,
    targetFrameRate: 30, useBrowserRecommendedResolution: true
  });
  const { scene, camera } = viewer;
  const { globe } = scene;
  scene.backgroundColor = C.Color.fromCssColorString('#101317');
  globe.baseColor = C.Color.fromCssColorString('#293e4c');
  globe.depthTestAgainstTerrain = true;
  globe.showGroundAtmosphere = true;
  globe.enableLighting = false;
  globe.maximumScreenSpaceError = 1.4;
  const ctrl = scene.screenSpaceCameraController;
  ctrl.minimumZoomDistance = MIN_HEIGHT;
  ctrl.maximumZoomDistance = 30000000;
  ctrl.enableCollisionDetection = true;
  viewer.screenSpaceEventHandler.removeInputAction(C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  const layers = viewer.imageryLayers;
  const base = await C.SingleTileImageryProvider.fromUrl(overview);
  layers.addImageryProvider(base);
  const satellite = new C.UrlTemplateImageryProvider({
    url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024/default/WGS84/{z}/{y}/{x}.jpg',
    tilingScheme: new C.GeographicTilingScheme(), maximumLevel: 13,
    credit: new C.Credit('<a href="https://maps.eox.at/">EOX Maps</a> · <a href="https://cloudless.eox.at/">EOxCloudless</a> © EOX IT Services GmbH (modified Copernicus Sentinel data 2024), <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/">CC BY-NC-SA 4.0</a>', true)
  });
  layers.addImageryProvider(satellite);
  // Polar summer composites use geographic WMS tiles, including the poles
  // beyond Sentinel-2's regular acquisition area.
  for (const [south,north,date] of [[83,90,'2024-07-01'],[-90,-82,'2024-01-10']]) {
    layers.addImageryProvider(new C.WebMapServiceImageryProvider({
      url: 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi',
      layers: 'MODIS_Terra_CorrectedReflectance_TrueColor',
      parameters: { format:'image/png', transparent:true, time:date },
      rectangle: C.Rectangle.fromDegrees(-180,south,180,north),
      maximumLevel: 9, enablePickFeatures:false, credit:'NASA GIBS · Terra MODIS'
    }));
  }
  viewer.creditDisplay.addStaticCredit(new C.Credit('<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> · OSRM', true));
  let terrainFailed = false, lastTileFailure = -Infinity;
  satellite.errorEvent.addEventListener(error => {
    lastTileFailure = performance.now();
    error.retry = error.timesRetried < 1;
  });
  async function terrain() {
    try {
      return await C.CesiumTerrainProvider.fromUrl('https://terrain.reearth.land/cesium-mesh/ellipsoid', {requestVertexNormals:true});
    } catch {
      return C.ArcGISTiledElevationTerrainProvider.fromUrl('https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer', {
        credit: 'Esri World Elevation · Maxar, Airbus DS, USGS, NGA, NASA, CGIAR, GEBCO and the GIS User Community'
      });
    }
  }
  terrain().then(provider => {
    viewer.terrainProvider = provider;
    provider.errorEvent.addEventListener(err => { lastTileFailure = performance.now(); err.retry = err.timesRetried < 1; });
  }).catch(() => { terrainFailed = true; });

  const places = new Map();
  for (const li of document.querySelectorAll('.visited-country-list li[data-country-id]')) {
    const en = li.querySelector('.country-en').textContent.trim();
    const zh = li.querySelector('.country-zh').textContent.trim();
    const xy = [Number(li.dataset.lon), Number(li.dataset.lat)];
    places.set(li.dataset.countryId, { id: li.dataset.countryId, en, zh, xy, li });
  }
  const fleet = createFleet(C, viewer, places);
  const notes = [
    { id:'jinan', en:'Jinan', zh:'济南', xy:[117.12,36.65] },
    { id:'huangshan', en:'Huangshan', zh:'黄山', xy:[118.17,30.13] },
    { id:'new_york_state', en:'New York State', zh:'纽约州', xy:[-75,43] }
  ];
  const pins = [...places.values(), ...notes];
  const ellipsoid = globe.ellipsoid;
  const labelLayer = shell.querySelector('[data-map-labels]');
  let selected = null, tilted = false;
  let labelsDirty = true;
  const lastView = new C.Matrix4();
  let lastWidth = 0, lastHeight = 0;
  globe.tileLoadProgressEvent.addEventListener(() => { labelsDirty = true; });
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const ground = c => globe.getHeight(c) ?? 0;
  function focus(lon, lat, height, pitch = -90, animate = true) {
    const target = C.Cartographic.fromDegrees(lon, lat);
    const meters = Math.max(MIN_HEIGHT, Math.min(30000000, height)) + ground(target);
    const options = {
      destination: C.Cartesian3.fromRadians(target.longitude, target.latitude, meters),
      orientation: { heading: 0, pitch: C.Math.toRadians(pitch), roll: 0 }
    };
    camera.cancelFlight();
    if (animate && !reduced.matches) camera.flyTo({...options,duration:1.25});
    else camera.setView(options);
  }
  function select(place) {
    selected = place;
    labelsDirty = true;
    picker.value = place.id;
    tilted = false;
    focus(...place.xy, MIN_HEIGHT);
    renderPanel();
  }
  function renderPanel() {
    panel.hidden = !selected;
    if (!selected) return;
    panel.querySelector('h3').textContent = tr(selected.en, selected.zh);
    const note = keyNotes[selected.id];
    panel.querySelector('.meta').textContent = note ? tr(note.en,note.zh) : '';
  }
  for (const place of pins) {
    const [lon,lat] = place.xy;
    place.coord = C.Cartographic.fromDegrees(lon,lat);
    place.world = C.Cartesian3.fromDegrees(lon,lat);
    place.normal = ellipsoid.geodeticSurfaceNormal(place.world, new C.Cartesian3());
    place.pixel = new C.Cartesian2();
    place.pin = document.createElement('button');
    place.pin.type = 'button';
    place.pin.className = 'atlas-pin';
    place.pin.tabIndex = -1; // The native picker provides keyboard access to every marker.
    place.pin.addEventListener('click', () => select(place));
    labelLayer.append(place.pin);
    if (place.li) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'atlas-country';
      button.append(...place.li.children); place.li.append(button);
      button.addEventListener('click', () => {
        shell.scrollIntoView({block:'center',behavior:reduced.matches?'instant':'smooth'});
        select(place);
      });
    }
  }
  const labelMetrics = document.createElement('canvas').getContext('2d');
  labelMetrics.font = '500 12px system-ui, sans-serif';
  function language() {
    labelsDirty = true;
    picker.replaceChildren(new Option(tr('Find a visited place','选择到访地点'),''));
    const display = new Intl.DisplayNames([tr('en','zh-CN')],{type:'region'});
    for (const place of pins) {
      const fullName = tr(place.en, place.zh);
      picker.add(new Option(fullName, place.id));
      place.pin.title = fullName;
      place.pin.setAttribute('aria-label',fullName);
      const flag = fullName.split(' ')[0];
      const code = [...flag].map(c => c.codePointAt(0) - 127397);
      const short = code.length === 2 && code.every(n => n>=65 && n<=90)
        ? flag + ' ' + display.of(String.fromCharCode(...code)) : fullName;
      place.shortName = short;
      place.fullName = fullName;
      place.shortWidth = Math.ceil(labelMetrics.measureText(short).width) + 18;
      place.fullWidth = Math.ceil(labelMetrics.measureText(fullName).width) + 18;
    }
    picker.value = selected?.id || '';
    const labels = {
      in:tr('Zoom in','放大'), out:tr('Zoom out','缩小'), tilt:tr('Tilt','倾斜'),
      home:tr('Globe','全球'), suv:tr('Locate SUV','定位 SUV'), close:tr('Close','关闭')
    };
    for (const el of shell.querySelectorAll('[data-action]')) {
      const key = el.dataset.action;
      el.setAttribute('aria-label',labels[key]); el.title = labels[key];
      if (key === 'tilt' || key === 'home') el.textContent = labels[key];
    }
    picker.setAttribute('aria-label', picker.options[0].text);
    renderPanel();
  }
  tools.hidden = false;
  language();
  new MutationObserver(language).observe(document.documentElement, {attributes:true,attributeFilter:['lang']});
  picker.addEventListener('change',()=> { const place = pins.find(p => p.id === picker.value); if (place) select(place); });
  function closePanel() {
    selected = null;
    picker.value = '';
    labelsDirty = true;
    renderPanel();
  }
  function altitude() {
    const pos = camera.positionCartographic;
    return pos.height - ground(pos);
  }
  function centerPoint() {
    const canvas = scene.canvas;
    const ray = camera.getPickRay(new C.Cartesian2(canvas.clientWidth/2, canvas.clientHeight/2));
    const hit = ray && globe.pick(ray,scene);
    return hit ? ellipsoid.cartesianToCartographic(hit) : camera.positionCartographic;
  }
  shell.addEventListener('click',event => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'close') return closePanel();
    if (action === 'home') {
      closePanel(); tilted = false; return focus(30,32,HOME_HEIGHT);
    }
    if (action === 'suv') {
      closePanel(); tilted = false;
      return focus(C.Math.toDegrees(fleet.truckPoint.longitude), C.Math.toDegrees(fleet.truckPoint.latitude), MIN_HEIGHT);
    }
    const center = centerPoint();
    if (action === 'tilt') {
      tilted = !tilted;
      const pitch = C.Math.toRadians(tilted ? -42 : -90);
      const target = C.Cartesian3.fromRadians(center.longitude,center.latitude,ground(center));
      camera.lookAt(target, new C.HeadingPitchRange(camera.heading,pitch,Math.max(MIN_HEIGHT,altitude()) / -Math.sin(pitch)));
      camera.lookAtTransform(C.Matrix4.IDENTITY);
    } else {
      tilted = false;
      focus(C.Math.toDegrees(center.longitude), C.Math.toDegrees(center.latitude), altitude() * (action === 'in' ? 0.45 : 2.2));
    }
  });

  focus(30,32,HOME_HEIGHT,-90,false);
  let active = true, previousTime = performance.now();
  const visibility = new IntersectionObserver(entries => {
    active = entries[0].isIntersecting;
    previousTime = performance.now();
    viewer.useDefaultRenderLoop = active && !document.hidden;
  });
  visibility.observe(shell);
  document.addEventListener('visibilitychange', () => {
    previousTime = performance.now();
    viewer.useDefaultRenderLoop = active && !document.hidden;
  });
  scene.preUpdate.addEventListener(() => {
    const now = performance.now();
    fleet.update(Math.min(.15,(now-previousTime)/1000)); previousTime = now;
  });
  const delta = new C.Cartesian3();
  const minPoint = new C.Cartographic();
  scene.postRender.addEventListener(() => {
    // Camera controls constrain zoom range along the view ray. Also enforce
    // vertical AGL for tilted views and as finer DEM tiles arrive.
    let h = altitude();
    if (h < MIN_HEIGHT - 1) {
      C.Cartographic.clone(camera.positionCartographic,minPoint);
      minPoint.height += MIN_HEIGHT - h;
      camera.position = ellipsoid.cartographicToCartesian(minPoint);
      h = MIN_HEIGHT;
    }
    const value = Math.round(h/1000).toLocaleString(tr('en','zh-CN')) + tr(' km above ground',' 公里 · 离地');
    if (heightText.value !== value) heightText.value = value;
    const warning = terrainFailed ? tr('Terrain unavailable','地形暂不可用') :
      (performance.now()-lastTileFailure < 7000 ? tr('Some map tiles are unavailable','部分地图图块暂不可用') : '');
    if (status.textContent !== warning) status.textContent = warning;
    status.hidden = !warning;
    const w = stage.clientWidth, height = stage.clientHeight;
    if (!labelsDirty && C.Matrix4.equals(lastView,camera.viewMatrix) &&
        w === lastWidth && height === lastHeight) return;
    C.Matrix4.clone(camera.viewMatrix,lastView);
    lastWidth = w;
    lastHeight = height;
    labelsDirty = false;
    const visible = [];
    for (const place of pins) {
      place.coord.height = ground(place.coord);
      ellipsoid.cartographicToCartesian(place.coord,place.world);
      C.Cartesian3.subtract(camera.positionWC,place.world,delta);
      const px = scene.cartesianToCanvasCoordinates(place.world,place.pixel);
      const show = px && C.Cartesian3.dot(place.normal,delta)>0 &&
        px.x>4 && px.x<w-4 && px.y>5 && px.y<height-5;
      place.pin.hidden = !show;
      if (show) visible.push(place);
    }
    visible.sort((a,b)=>Number(b===selected)-Number(a===selected) ||
      Math.hypot(a.pixel.x-w/2,a.pixel.y-height/2)-Math.hypot(b.pixel.x-w/2,b.pixel.y-height/2));
    const labels = [];
    for (const place of visible) {
      const {x,y} = place.pixel;
      const detailed = h <= 400000 || place === selected;
      const label = detailed ? place.fullName : place.shortName;
      if (place.pin.textContent !== label) place.pin.textContent = label;
      const right = x + (detailed ? place.fullWidth : place.shortWidth);
      const fits = right < w && !labels.some(box=> x<box.right+4 && right>box.x-4 && Math.abs(y-box.y)<22);
      place.pin.classList.toggle('dot-only', !fits);
      place.pin.classList.toggle('chosen',place===selected);
      if (fits) labels.push({x,right,y});
      place.pin.style.transform = 'translate('+Math.round(x)+'px,'+Math.round(y)+'px) translateY(-50%)';
    }
  });
}
init().catch(error => {
  console.error('Travel globe',error);
  status.hidden = false;
  status.textContent = tr('The 3D globe could not load. The visited places are listed below.', '三维地球仪暂时无法加载，可在下方查看旅行清单。');
});
