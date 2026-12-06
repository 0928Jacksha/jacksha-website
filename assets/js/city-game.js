"use strict";

(function () {
  const root = document.querySelector("[data-city-game-root]");
  const canvas = document.querySelector("[data-city-game-canvas]");
  if (!root || !(canvas instanceof HTMLCanvasElement)) return;

  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return;

  const VIEW = { width: 960, height: 540 };
  const WORLD = Object.freeze({ width: 2400, height: 1800 });
  const FIXED_DT = 1 / 60;
  const ROAD_WIDTH = 150;
  const verticalRoads = [340, 940, 1540, 2140];
  const horizontalRoads = [280, 800, 1320];
  const keys = new Set();
  const touchKeys = new Set();
  const queued = { interact: false, fire: false };
  const camera = { x: 0, y: 0, shake: 0 };
  const pointer = { x: VIEW.width * 0.5, y: VIEW.height * 0.5, inside: false };
  const START = Object.freeze({ x: 940, y: 800 });
  const CHECKPOINT = Object.freeze({ x: 1540, y: 800 });
  const RETURN_POINT = Object.freeze({ x: 940, y: 800 });
  const colors = ["#8fa6b8", "#d5b36b", "#b58478", "#7e9a85", "#9b8eae"];

  let dpr = 1;
  let rafId = 0;
  let lastFrame = performance.now();
  let accumulator = 0;
  let manualClock = false;
  let randomSeed = 0x2f6e2b1;

  const state = {
    screen: "menu",
    mission: 0,
    score: 0,
    elapsed: 0,
    fireCooldown: 0,
    status: "",
    statusTimer: 0,
    targetsHit: 0,
    completed: false,
    impactFlash: 0,
    player: null,
    car: null,
    buildings: [],
    park: null,
    npcs: [],
    traffic: [],
    projectiles: [],
    particles: [],
    targets: []
  };

  const dom = {
    start: document.querySelector("#city-game-start"),
    pause: document.querySelector("#city-game-pause"),
    resume: document.querySelector("#city-game-resume"),
    restart: document.querySelector("#city-game-restart"),
    fullscreen: document.querySelector("#city-game-fullscreen"),
    overlay: document.querySelector("[data-city-game-overlay], [data-city-game-start-overlay]"),
    pauseOverlay: document.querySelector("[data-city-game-pause-overlay]"),
    fullscreenTarget: document.querySelector("[data-city-game-fullscreen-target]"),
    crosshair: document.querySelector(".city-game-crosshair"),
    liveStatus: document.querySelector("[data-city-game-status]"),
    hudState: document.querySelector("[data-city-game-state]"),
    hudScore: document.querySelector("[data-city-game-score]"),
    hudHealth: document.querySelector("[data-city-game-health]"),
    hudAmmo: document.querySelector("[data-city-game-ammo]"),
    hudObjective: document.querySelector("[data-city-game-objective]")
  };

  function isChinese() {
    return document.documentElement.lang.toLowerCase().startsWith("zh");
  }

  function copy(en, zh) {
    return isChinese() ? zh : en;
  }

  function seededRandom() {
    randomSeed = (1664525 * randomSeed + 1013904223) >>> 0;
    return randomSeed / 4294967296;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function lerp(a, b, amount) {
    return a + (b - a) * amount;
  }

  function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function angleDifference(a, b) {
    return Math.atan2(Math.sin(b - a), Math.cos(b - a));
  }

  function pointInRect(x, y, rect) {
    return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
  }

  function circleTouchesRect(x, y, radius, rect) {
    const nearestX = clamp(x, rect.x, rect.x + rect.w);
    const nearestY = clamp(y, rect.y, rect.y + rect.h);
    const dx = x - nearestX;
    const dy = y - nearestY;
    return dx * dx + dy * dy < radius * radius;
  }

  function resolveCircleAgainstRect(entity, radius, rect) {
    if (!circleTouchesRect(entity.x, entity.y, radius, rect)) return false;

    if (pointInRect(entity.x, entity.y, rect)) {
      const left = entity.x - rect.x;
      const right = rect.x + rect.w - entity.x;
      const top = entity.y - rect.y;
      const bottom = rect.y + rect.h - entity.y;
      const nearest = Math.min(left, right, top, bottom);
      if (nearest === left) entity.x = rect.x - radius;
      else if (nearest === right) entity.x = rect.x + rect.w + radius;
      else if (nearest === top) entity.y = rect.y - radius;
      else entity.y = rect.y + rect.h + radius;
      return true;
    }

    const nearestX = clamp(entity.x, rect.x, rect.x + rect.w);
    const nearestY = clamp(entity.y, rect.y, rect.y + rect.h);
    let dx = entity.x - nearestX;
    let dy = entity.y - nearestY;
    const length = Math.hypot(dx, dy) || 1;
    const overlap = radius - length;
    dx /= length;
    dy /= length;
    entity.x += dx * overlap;
    entity.y += dy * overlap;
    return true;
  }

  function keepInWorld(entity, radius) {
    entity.x = clamp(entity.x, radius, WORLD.width - radius);
    entity.y = clamp(entity.y, radius, WORLD.height - radius);
  }

  function resolveWorldCollision(entity, radius) {
    let hit = false;
    for (const building of state.buildings) {
      if (resolveCircleAgainstRect(entity, radius, building)) hit = true;
    }
    keepInWorld(entity, radius);
    return hit;
  }

  function createWorld() {
    const xEdges = [0];
    for (const road of verticalRoads) {
      xEdges.push(road - ROAD_WIDTH * 0.5, road + ROAD_WIDTH * 0.5);
    }
    xEdges.push(WORLD.width);

    const yEdges = [0];
    for (const road of horizontalRoads) {
      yEdges.push(road - ROAD_WIDTH * 0.5, road + ROAD_WIDTH * 0.5);
    }
    yEdges.push(WORLD.height);

    const xBlocks = [];
    for (let i = 0; i < xEdges.length - 1; i += 2) {
      xBlocks.push({ start: xEdges[i], end: xEdges[i + 1] });
    }
    const yBlocks = [];
    for (let i = 0; i < yEdges.length - 1; i += 2) {
      yBlocks.push({ start: yEdges[i], end: yEdges[i + 1] });
    }

    const buildings = [];
    let buildingId = 1;
    xBlocks.forEach((xBlock, xIndex) => {
      yBlocks.forEach((yBlock, yIndex) => {
        const blockWidth = xBlock.end - xBlock.start;
        const blockHeight = yBlock.end - yBlock.start;
        if (blockWidth < 185 || blockHeight < 165) return;

        const isPark = xIndex === 3 && yIndex === 1;
        if (isPark) {
          state.park = {
            x: xBlock.start + 18,
            y: yBlock.start + 18,
            w: blockWidth - 36,
            h: blockHeight - 36
          };
          return;
        }

        const padding = 25;
        const availableWidth = blockWidth - padding * 2;
        const availableHeight = blockHeight - padding * 2;
        const split = availableWidth > 360 && yIndex % 2 === 0;

        if (split) {
          const alley = 16;
          const firstWidth = Math.floor((availableWidth - alley) * 0.54);
          const secondWidth = availableWidth - alley - firstWidth;
          buildings.push({
            id: `building-${buildingId++}`,
            x: xBlock.start + padding,
            y: yBlock.start + padding,
            w: firstWidth,
            h: availableHeight,
            height: 5 + ((xIndex * 3 + yIndex * 5) % 8),
            tone: (xIndex + yIndex) % 4
          });
          buildings.push({
            id: `building-${buildingId++}`,
            x: xBlock.start + padding + firstWidth + alley,
            y: yBlock.start + padding,
            w: secondWidth,
            h: availableHeight,
            height: 7 + ((xIndex * 5 + yIndex * 2) % 10),
            tone: (xIndex + yIndex + 2) % 4
          });
        } else {
          buildings.push({
            id: `building-${buildingId++}`,
            x: xBlock.start + padding,
            y: yBlock.start + padding,
            w: availableWidth,
            h: availableHeight,
            height: 5 + ((xIndex * 4 + yIndex * 7) % 13),
            tone: (xIndex + yIndex) % 4
          });
        }
      });
    });

    state.buildings = buildings;
  }

  function createPlayer() {
    return {
      x: START.x - 42,
      y: START.y + 4,
      vx: 0,
      vy: 0,
      angle: 0,
      radius: 11,
      health: 100,
      inVehicle: false,
      invulnerable: 0
    };
  }

  function createCar() {
    return {
      id: "player-cab",
      x: START.x + 72,
      y: START.y,
      angle: 0,
      speed: 0,
      radius: 27,
      occupied: false,
      impact: 0,
      distanceDriven: 0
    };
  }

  function createNpcs() {
    const spawns = [
      [835, 632], [1040, 640], [1220, 710], [1435, 910], [1645, 905],
      [1800, 900], [690, 900], [520, 705], [1025, 1080], [2080, 690]
    ];

    return spawns.map(([x, y], index) => ({
      id: `npc-${index + 1}`,
      x,
      y,
      vx: 0,
      vy: 0,
      angle: (index * 1.7) % (Math.PI * 2),
      radius: 9,
      speed: 23 + (index % 4) * 2,
      thinkTimer: 0.6 + seededRandom() * 2,
      state: "walking",
      fearTimer: 0,
      stunTimer: 0,
      speechTimer: 0,
      color: colors[index % colors.length]
    }));
  }

  function createTraffic() {
    return [
      { id: "traffic-1", x: 902, y: 120, angle: Math.PI * 0.5, speed: 78, axis: "y", direction: 1, color: "#c8c7bf" },
      { id: "traffic-2", x: 978, y: 1580, angle: -Math.PI * 0.5, speed: 66, axis: "y", direction: -1, color: "#6e8796" },
      { id: "traffic-3", x: 160, y: 764, angle: 0, speed: 74, axis: "x", direction: 1, color: "#b36f62" },
      { id: "traffic-4", x: 2280, y: 838, angle: Math.PI, speed: 70, axis: "x", direction: -1, color: "#808784" }
    ];
  }

  function createTargets() {
    return [
      { id: "paper-target-1", x: 1745, y: 510, hit: false },
      { id: "paper-target-2", x: 1845, y: 565, hit: false },
      { id: "paper-target-3", x: 1940, y: 485, hit: false }
    ];
  }

  function resetGame(shouldPlay = true) {
    randomSeed = 0x2f6e2b1;
    state.mission = 0;
    state.score = 0;
    state.elapsed = 0;
    state.fireCooldown = 0;
    state.status = "";
    state.statusTimer = 0;
    state.targetsHit = 0;
    state.completed = false;
    state.impactFlash = 0;
    state.player = createPlayer();
    state.car = createCar();
    state.npcs = createNpcs();
    state.traffic = createTraffic();
    state.projectiles = [];
    state.particles = [];
    state.targets = createTargets();
    state.screen = shouldPlay ? "playing" : "menu";
    accumulator = 0;
    keys.clear();
    touchKeys.clear();
    queued.interact = false;
    queued.fire = false;
    updateCamera(1);
    syncOverlay();
    updateHud();
    render();
  }

  function objectiveText() {
    if (state.completed) {
      return copy("District run complete — free explore unlocked.", "街区任务完成——自由探索已解锁。");
    }
    if (state.mission === 0) {
      return copy("Walk to the yellow cab and press E or Enter.", "走到黄色出租车旁，按 E 或回车键进入。");
    }
    if (state.mission === 1) {
      return copy("Drive east to the amber checkpoint.", "向东驾驶，前往琥珀色检查点。");
    }
    if (state.mission === 2) {
      return copy(`Exit and tag the paper targets (${state.targetsHit}/3).`, `下车并命中纸靶（${state.targetsHit}/3）。`);
    }
    return copy("Get back in the cab and return to the blue marker.", "重新上车，返回蓝色标记点。");
  }

  function setStatus(en, zh, duration = 2.5) {
    state.status = copy(en, zh);
    state.statusTimer = duration;
  }

  function inputDown(...codes) {
    return codes.some((code) => keys.has(code) || touchKeys.has(code));
  }

  function movementAxes() {
    const horizontal = (inputDown("KeyD", "ArrowRight", "right") ? 1 : 0) - (inputDown("KeyA", "ArrowLeft", "left") ? 1 : 0);
    const vertical = (inputDown("KeyS", "ArrowDown", "down") ? 1 : 0) - (inputDown("KeyW", "ArrowUp", "up") ? 1 : 0);
    return { horizontal, vertical };
  }

  function updatePlayer(dt) {
    const player = state.player;
    if (player.inVehicle) {
      player.x = state.car.x;
      player.y = state.car.y;
      player.angle = state.car.angle;
      player.vx = Math.cos(state.car.angle) * state.car.speed;
      player.vy = Math.sin(state.car.angle) * state.car.speed;
      return;
    }

    const { horizontal, vertical } = movementAxes();
    const magnitude = Math.hypot(horizontal, vertical);
    const sprinting = inputDown("ShiftLeft", "ShiftRight");
    const maxSpeed = sprinting ? 170 : 116;
    const acceleration = sprinting ? 920 : 720;

    if (magnitude > 0) {
      const nx = horizontal / magnitude;
      const ny = vertical / magnitude;
      player.vx += nx * acceleration * dt;
      player.vy += ny * acceleration * dt;
      const speed = Math.hypot(player.vx, player.vy);
      if (speed > maxSpeed) {
        player.vx = (player.vx / speed) * maxSpeed;
        player.vy = (player.vy / speed) * maxSpeed;
      }
      if (!pointer.inside) {
        player.angle = Math.atan2(ny, nx);
      }
    } else {
      const drag = Math.exp(-9 * dt);
      player.vx *= drag;
      player.vy *= drag;
    }

    if (pointer.inside) {
      const worldPointerX = pointer.x + camera.x;
      const worldPointerY = pointer.y + camera.y;
      player.angle += angleDifference(player.angle, Math.atan2(worldPointerY - player.y, worldPointerX - player.x)) * Math.min(1, dt * 18);
    }

    player.x += player.vx * dt;
    resolveWorldCollision(player, player.radius);
    player.y += player.vy * dt;
    resolveWorldCollision(player, player.radius);

    if (player.invulnerable > 0) player.invulnerable -= dt;
  }

  function updateCar(dt) {
    const car = state.car;
    car.impact = Math.max(0, car.impact - dt * 4);
    if (!car.occupied) {
      car.speed *= Math.exp(-3.4 * dt);
      if (Math.abs(car.speed) < 0.2) car.speed = 0;
      return;
    }

    const { horizontal, vertical } = movementAxes();
    const throttle = -vertical;
    const forwardSpeed = car.speed;

    if (throttle > 0) {
      car.speed += 188 * dt;
    } else if (throttle < 0) {
      if (forwardSpeed > 12) car.speed -= 330 * dt;
      else car.speed -= 118 * dt;
    } else {
      car.speed *= Math.exp(-1.15 * dt);
    }

    if (inputDown("Space", "handbrake")) {
      car.speed *= Math.exp(-5.8 * dt);
    }

    car.speed = clamp(car.speed, -82, 255);
    if (Math.abs(car.speed) < 0.25) car.speed = 0;

    const speedRatio = clamp(Math.abs(car.speed) / 150, 0, 1);
    if (Math.abs(car.speed) > 1) {
      const steeringRate = (0.55 + speedRatio * 1.45) * Math.sign(car.speed);
      car.angle += horizontal * steeringRate * dt;
    }

    const oldX = car.x;
    const oldY = car.y;
    const moveX = Math.cos(car.angle) * car.speed * dt;
    const moveY = Math.sin(car.angle) * car.speed * dt;
    car.x += moveX;
    car.y += moveY;

    let collided = false;
    for (const building of state.buildings) {
      if (circleTouchesRect(car.x, car.y, car.radius, building)) {
        collided = true;
        break;
      }
    }
    if (!collided) {
      for (const vehicle of state.traffic) {
        if (distance(car, vehicle) < car.radius + 25) {
          collided = true;
          break;
        }
      }
    }
    if (car.x < car.radius || car.x > WORLD.width - car.radius || car.y < car.radius || car.y > WORLD.height - car.radius) {
      collided = true;
    }

    if (collided) {
      car.x = oldX;
      car.y = oldY;
      const impactSpeed = Math.abs(car.speed);
      car.speed *= -0.18;
      car.impact = clamp(impactSpeed / 120, 0.25, 1);
      camera.shake = clamp(impactSpeed / 16, 2, 9);
      state.impactFlash = clamp(impactSpeed / 180, 0.12, 0.55);
      setStatus("Impact absorbed by the prototype collision model.", "原型碰撞模型已吸收撞击。", 1.4);
    } else {
      car.distanceDriven += Math.hypot(moveX, moveY);
    }
  }

  function updateTraffic(dt) {
    for (const vehicle of state.traffic) {
      if (vehicle.axis === "x") {
        vehicle.x += vehicle.speed * vehicle.direction * dt;
        if (vehicle.x < -70) vehicle.x = WORLD.width + 70;
        if (vehicle.x > WORLD.width + 70) vehicle.x = -70;
      } else {
        vehicle.y += vehicle.speed * vehicle.direction * dt;
        if (vehicle.y < -70) vehicle.y = WORLD.height + 70;
        if (vehicle.y > WORLD.height + 70) vehicle.y = -70;
      }

      const player = state.player;
      if (!player.inVehicle && player.invulnerable <= 0 && distance(player, vehicle) < 27) {
        player.health = Math.max(0, player.health - 8);
        player.invulnerable = 1.2;
        const angle = Math.atan2(player.y - vehicle.y, player.x - vehicle.x);
        player.vx = Math.cos(angle) * 220;
        player.vy = Math.sin(angle) * 220;
        camera.shake = 6;
        setStatus("Watch the traffic flow.", "注意来车。", 1.5);
      }
    }
  }

  function scareNpc(npc, sourceX, sourceY, duration = 2.5) {
    npc.state = "fleeing";
    npc.fearTimer = Math.max(npc.fearTimer, duration);
    npc.angle = Math.atan2(npc.y - sourceY, npc.x - sourceX);
  }

  function updateNpcs(dt) {
    for (const npc of state.npcs) {
      npc.speechTimer = Math.max(0, npc.speechTimer - dt);

      if (npc.stunTimer > 0) {
        npc.stunTimer -= dt;
        npc.state = "stunned";
        npc.vx *= Math.exp(-10 * dt);
        npc.vy *= Math.exp(-10 * dt);
        if (npc.stunTimer <= 0) {
          npc.state = "walking";
          npc.thinkTimer = 0;
        }
        continue;
      }

      const movingCar = state.car;
      if (Math.abs(movingCar.speed) > 55 && distance(npc, movingCar) < 100) {
        scareNpc(npc, movingCar.x, movingCar.y, 2.2);
      }

      if (npc.fearTimer > 0) {
        npc.fearTimer -= dt;
        npc.state = "fleeing";
      } else {
        npc.state = "walking";
        npc.thinkTimer -= dt;
        if (npc.thinkTimer <= 0) {
          npc.angle += (seededRandom() - 0.5) * 2.4;
          npc.thinkTimer = 1.5 + seededRandom() * 3.2;
        }
      }

      const speed = npc.state === "fleeing" ? 82 : npc.speed;
      npc.vx = lerp(npc.vx, Math.cos(npc.angle) * speed, Math.min(1, dt * 5));
      npc.vy = lerp(npc.vy, Math.sin(npc.angle) * speed, Math.min(1, dt * 5));
      const oldX = npc.x;
      const oldY = npc.y;
      npc.x += npc.vx * dt;
      npc.y += npc.vy * dt;

      if (resolveWorldCollision(npc, npc.radius)) {
        npc.x = oldX;
        npc.y = oldY;
        npc.angle += Math.PI * (0.55 + seededRandom() * 0.45);
        npc.thinkTimer = 0.8 + seededRandom();
      }
    }
  }

  function spawnParticles(x, y, color, count = 8) {
    for (let i = 0; i < count; i += 1) {
      const angle = seededRandom() * Math.PI * 2;
      const speed = 30 + seededRandom() * 90;
      state.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 0.25 + seededRandom() * 0.35,
        maxLife: 0.6,
        color
      });
    }
  }

  function fireProjectile() {
    if (state.screen !== "playing" || state.player.inVehicle || state.fireCooldown > 0) return;
    const player = state.player;
    const angle = player.angle;
    const muzzle = 16;
    state.projectiles.push({
      x: player.x + Math.cos(angle) * muzzle,
      y: player.y + Math.sin(angle) * muzzle,
      vx: Math.cos(angle) * 580,
      vy: Math.sin(angle) * 580,
      angle,
      life: 1.25
    });
    state.fireCooldown = 0.2;
    camera.shake = Math.max(camera.shake, 1.6);
  }

  function updateProjectiles(dt) {
    for (let i = state.projectiles.length - 1; i >= 0; i -= 1) {
      const projectile = state.projectiles[i];
      projectile.life -= dt;
      projectile.x += projectile.vx * dt;
      projectile.y += projectile.vy * dt;

      let remove = projectile.life <= 0 || projectile.x < 0 || projectile.y < 0 || projectile.x > WORLD.width || projectile.y > WORLD.height;
      if (!remove) {
        for (const building of state.buildings) {
          if (pointInRect(projectile.x, projectile.y, building)) {
            spawnParticles(projectile.x, projectile.y, "#f1d7a2", 5);
            remove = true;
            break;
          }
        }
      }

      if (!remove && state.mission >= 2) {
        for (const target of state.targets) {
          if (!target.hit && Math.hypot(projectile.x - target.x, projectile.y - target.y) < 20) {
            target.hit = true;
            state.targetsHit += 1;
            state.score += 150;
            spawnParticles(target.x, target.y, "#e2ad44", 14);
            setStatus("Paper target tagged.", "纸靶命中。", 1.25);
            remove = true;
            break;
          }
        }
      }

      if (!remove) {
        for (const npc of state.npcs) {
          if (npc.stunTimer <= 0 && Math.hypot(projectile.x - npc.x, projectile.y - npc.y) < npc.radius + 5) {
            npc.stunTimer = 2.8;
            npc.state = "stunned";
            spawnParticles(npc.x, npc.y, "#d8ecff", 10);
            setStatus("Training round: NPC recovers in three seconds.", "训练弹命中：NPC 将在三秒内恢复。", 2);
            remove = true;
            break;
          }
        }
      }

      if (remove) state.projectiles.splice(i, 1);
    }
  }

  function updateParticles(dt) {
    for (let i = state.particles.length - 1; i >= 0; i -= 1) {
      const particle = state.particles[i];
      particle.life -= dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.vx *= Math.exp(-4 * dt);
      particle.vy *= Math.exp(-4 * dt);
      if (particle.life <= 0) state.particles.splice(i, 1);
    }
  }

  function findNearestNpc() {
    let nearest = null;
    let nearestDistance = Infinity;
    for (const npc of state.npcs) {
      const currentDistance = distance(state.player, npc);
      if (currentDistance < nearestDistance) {
        nearest = npc;
        nearestDistance = currentDistance;
      }
    }
    return { npc: nearest, distance: nearestDistance };
  }

  function interact() {
    if (state.screen !== "playing") return;
    const player = state.player;
    const car = state.car;

    if (player.inVehicle) {
      if (Math.abs(car.speed) > 18) {
        setStatus("Slow below 18 before leaving the vehicle.", "车速降到 18 以下才能下车。", 1.8);
        return;
      }

      const side = {
        x: car.x + Math.cos(car.angle + Math.PI * 0.5) * 42,
        y: car.y + Math.sin(car.angle + Math.PI * 0.5) * 42
      };
      player.x = side.x;
      player.y = side.y;
      if (resolveWorldCollision(player, player.radius)) {
        player.x = car.x + Math.cos(car.angle - Math.PI * 0.5) * 42;
        player.y = car.y + Math.sin(car.angle - Math.PI * 0.5) * 42;
        resolveWorldCollision(player, player.radius);
      }
      player.inVehicle = false;
      car.occupied = false;
      player.vx = 0;
      player.vy = 0;
      setStatus("On foot.", "已下车。", 1.1);
      return;
    }

    if (distance(player, car) < 48) {
      player.inVehicle = true;
      car.occupied = true;
      player.x = car.x;
      player.y = car.y;
      if (state.mission === 0) {
        state.mission = 1;
        state.score += 100;
      }
      setStatus("Vehicle physics online.", "车辆物理已启动。", 1.4);
      return;
    }

    const nearby = findNearestNpc();
    if (nearby.npc && nearby.distance < 42) {
      nearby.npc.speechTimer = 2.4;
      setStatus("Pedestrian: Midtown is calmer one block north.", "路人：往北一个街区更安静。", 2.4);
      return;
    }

    setStatus("Nothing close enough to interact with.", "附近没有可交互对象。", 1.2);
  }

  function updateMission() {
    if (state.mission === 1 && state.player.inVehicle && distance(state.car, CHECKPOINT) < 86) {
      state.mission = 2;
      state.score += 250;
      setStatus("Checkpoint reached. Park and tag the three paper targets.", "已到达检查点。停车并命中三个纸靶。", 3);
    }

    if (state.mission === 2 && state.targetsHit >= state.targets.length) {
      state.mission = 3;
      state.score += 300;
      setStatus("Training complete. Return the cab to the blue marker.", "训练完成。把出租车开回蓝色标记。", 3);
    }

    if (state.mission === 3 && !state.completed && state.player.inVehicle && distance(state.car, RETURN_POINT) < 82) {
      state.completed = true;
      state.score += 500;
      setStatus("Borough Run complete. Free explore continues.", "街区任务完成。可以继续自由探索。", 5);
    }
  }

  function updateCamera(force = 0) {
    const focus = state.player.inVehicle ? state.car : state.player;
    const targetX = clamp(focus.x - VIEW.width * 0.5, 0, WORLD.width - VIEW.width);
    const targetY = clamp(focus.y - VIEW.height * 0.5, 0, WORLD.height - VIEW.height);
    const amount = force || 0.13;
    camera.x = lerp(camera.x, targetX, amount);
    camera.y = lerp(camera.y, targetY, amount);
    camera.shake *= 0.84;
  }

  function step(dt) {
    if (state.screen !== "playing") return;
    state.elapsed += dt;
    state.fireCooldown = Math.max(0, state.fireCooldown - dt);
    state.statusTimer = Math.max(0, state.statusTimer - dt);
    state.impactFlash = Math.max(0, state.impactFlash - dt * 2.8);

    updatePlayer(dt);
    updateCar(dt);
    updateTraffic(dt);
    updateNpcs(dt);
    updateProjectiles(dt);
    updateParticles(dt);

    if (state.player.health <= 0) {
      state.player.x = START.x - 42;
      state.player.y = START.y + 4;
      state.player.vx = 0;
      state.player.vy = 0;
      state.player.health = 100;
      state.player.invulnerable = 2;
      state.score = Math.max(0, state.score - 100);
      setStatus("Reset at the last safe intersection.", "已在最近的安全路口重置。", 2.2);
    }

    if (queued.interact) interact();
    if (queued.fire || (inputDown("Space", "fire") && !state.player.inVehicle)) fireProjectile();
    queued.interact = false;
    queued.fire = false;

    updateMission();
    updateCamera();
  }

  function screenX(worldX) {
    return worldX - camera.x;
  }

  function screenY(worldY) {
    return worldY - camera.y;
  }

  function isVisible(entity, margin = 80) {
    return entity.x >= camera.x - margin && entity.x <= camera.x + VIEW.width + margin && entity.y >= camera.y - margin && entity.y <= camera.y + VIEW.height + margin;
  }

  function drawRoads(ctx) {
    ctx.fillStyle = "#9b9a92";
    ctx.fillRect(0, 0, WORLD.width, WORLD.height);

    ctx.fillStyle = "#30373d";
    for (const road of verticalRoads) {
      ctx.fillRect(road - ROAD_WIDTH * 0.5, 0, ROAD_WIDTH, WORLD.height);
    }
    for (const road of horizontalRoads) {
      ctx.fillRect(0, road - ROAD_WIDTH * 0.5, WORLD.width, ROAD_WIDTH);
    }

    ctx.lineWidth = 2;
    ctx.setLineDash([20, 18]);
    ctx.strokeStyle = "rgba(236, 203, 112, 0.62)";
    for (const road of verticalRoads) {
      ctx.beginPath();
      ctx.moveTo(road, 0);
      ctx.lineTo(road, WORLD.height);
      ctx.stroke();
    }
    for (const road of horizontalRoads) {
      ctx.beginPath();
      ctx.moveTo(0, road);
      ctx.lineTo(WORLD.width, road);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    ctx.fillStyle = "rgba(238, 238, 225, 0.72)";
    for (const vx of verticalRoads) {
      for (const hy of horizontalRoads) {
        for (let i = -3; i <= 3; i += 1) {
          ctx.fillRect(vx - 62 + i * 18, hy - 95, 9, 40);
          ctx.fillRect(vx - 62 + i * 18, hy + 55, 9, 40);
          ctx.fillRect(vx - 95, hy - 62 + i * 18, 40, 9);
          ctx.fillRect(vx + 55, hy - 62 + i * 18, 40, 9);
        }
      }
    }

    ctx.save();
    ctx.fillStyle = "rgba(236, 238, 236, 0.2)";
    ctx.font = "600 13px system-ui, sans-serif";
    ctx.textAlign = "center";
    verticalRoads.forEach((road, index) => {
      ctx.save();
      ctx.translate(road + 48, 560);
      ctx.rotate(Math.PI * 0.5);
      ctx.fillText(["10 AVE", "8 AVE", "6 AVE", "2 AVE"][index], 0, 0);
      ctx.restore();
    });
    horizontalRoads.forEach((road, index) => {
      ctx.fillText(["W 52 ST", "W 42 ST", "W 32 ST"][index], 620, road + 48);
    });
    ctx.restore();
  }

  function drawPark(ctx) {
    const park = state.park;
    if (!park) return;
    ctx.fillStyle = "#667c63";
    ctx.fillRect(park.x, park.y, park.w, park.h);
    ctx.strokeStyle = "rgba(243, 229, 195, 0.28)";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(park.x + 20, park.y + park.h * 0.5);
    ctx.lineTo(park.x + park.w - 20, park.y + park.h * 0.5);
    ctx.moveTo(park.x + park.w * 0.5, park.y + 20);
    ctx.lineTo(park.x + park.w * 0.5, park.y + park.h - 20);
    ctx.stroke();

    for (let x = park.x + 34; x < park.x + park.w - 20; x += 58) {
      for (let y = park.y + 34; y < park.y + park.h - 20; y += 62) {
        if (Math.abs(x - (park.x + park.w * 0.5)) < 34 || Math.abs(y - (park.y + park.h * 0.5)) < 34) continue;
        ctx.fillStyle = "rgba(22, 45, 31, 0.26)";
        ctx.beginPath();
        ctx.arc(x + 3, y + 4, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#3f6147";
        ctx.beginPath();
        ctx.arc(x, y, 10, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.fillStyle = "rgba(247, 239, 216, 0.78)";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.fillText("BOROUGH COMMON", park.x + 22, park.y + 25);
  }

  function drawBuildings(ctx) {
    const tones = ["#4d555e", "#58616a", "#5f5a59", "#4b5657"];
    for (const building of state.buildings) {
      const shadow = Math.min(18, 5 + building.height * 0.7);
      ctx.fillStyle = "rgba(7, 11, 15, 0.25)";
      ctx.fillRect(building.x + shadow, building.y + shadow, building.w, building.h);
      ctx.fillStyle = tones[building.tone];
      ctx.fillRect(building.x, building.y, building.w, building.h);
      ctx.strokeStyle = "rgba(241, 237, 225, 0.2)";
      ctx.lineWidth = 2;
      ctx.strokeRect(building.x + 1, building.y + 1, building.w - 2, building.h - 2);

      ctx.fillStyle = "rgba(21, 28, 34, 0.3)";
      const inset = 14 + (building.height % 3) * 3;
      ctx.fillRect(building.x + inset, building.y + inset, Math.max(20, building.w - inset * 2), Math.max(18, building.h - inset * 2));

      ctx.fillStyle = "rgba(226, 190, 112, 0.42)";
      const windowCount = Math.max(2, Math.floor(building.w / 42));
      for (let i = 0; i < windowCount; i += 1) {
        const wx = building.x + 18 + i * ((building.w - 36) / Math.max(1, windowCount - 1));
        ctx.fillRect(wx - 2, building.y + 7, 4, 3);
        ctx.fillRect(wx - 2, building.y + building.h - 10, 4, 3);
      }
    }
  }

  function drawCheckpoint(ctx, point, color, label) {
    const pulse = 1 + Math.sin(state.elapsed * 3.2) * 0.08;
    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.scale(pulse, pulse);
    ctx.fillStyle = `${color}24`;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = "700 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(label, 0, -68);
    ctx.restore();
  }

  function drawVehicle(ctx, vehicle, isPlayerCar = false) {
    if (!isVisible(vehicle, 60)) return;
    ctx.save();
    ctx.translate(vehicle.x, vehicle.y);
    ctx.rotate(vehicle.angle);
    ctx.fillStyle = "rgba(8, 12, 16, 0.3)";
    ctx.fillRect(-25, -12, 58, 29);
    ctx.fillStyle = isPlayerCar ? (vehicle.impact > 0 ? "#f1c969" : "#d9a441") : vehicle.color;
    ctx.fillRect(-30, -14, 60, 28);
    ctx.fillStyle = "#202b33";
    ctx.fillRect(-11, -11, 25, 22);
    ctx.fillStyle = "rgba(229, 240, 242, 0.64)";
    ctx.fillRect(-8, -9, 8, 18);
    ctx.fillRect(3, -9, 8, 18);
    ctx.fillStyle = "#11161a";
    ctx.fillRect(-20, -18, 12, 4);
    ctx.fillRect(10, -18, 12, 4);
    ctx.fillRect(-20, 14, 12, 4);
    ctx.fillRect(10, 14, 12, 4);
    if (isPlayerCar) {
      ctx.fillStyle = "#f6e7bd";
      ctx.font = "700 8px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("BORO", 0, 3);
    }
    ctx.restore();
  }

  function drawPlayer(ctx) {
    const player = state.player;
    if (player.inVehicle || !isVisible(player)) return;
    ctx.save();
    ctx.translate(player.x, player.y);
    ctx.rotate(player.angle);
    ctx.fillStyle = "rgba(3, 7, 10, 0.32)";
    ctx.beginPath();
    ctx.ellipse(3, 5, 12, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = player.invulnerable > 0 && Math.floor(state.elapsed * 12) % 2 === 0 ? "rgba(255,255,255,0.5)" : "#dce6e7";
    ctx.beginPath();
    ctx.arc(0, 0, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#d9a441";
    ctx.beginPath();
    ctx.moveTo(15, 0);
    ctx.lineTo(4, -5);
    ctx.lineTo(4, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawNpc(ctx, npc) {
    if (!isVisible(npc)) return;
    ctx.save();
    ctx.translate(npc.x, npc.y);
    ctx.rotate(npc.angle);
    ctx.fillStyle = "rgba(3, 7, 10, 0.24)";
    ctx.beginPath();
    ctx.ellipse(2, 4, 9, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = npc.state === "stunned" ? "#9ec8e7" : npc.color;
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(247, 240, 220, 0.8)";
    ctx.beginPath();
    ctx.arc(3, 0, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (npc.speechTimer > 0) {
      ctx.fillStyle = "rgba(12, 17, 22, 0.9)";
      ctx.fillRect(npc.x - 42, npc.y - 39, 84, 22);
      ctx.fillStyle = "#f2f5fa";
      ctx.font = "10px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(copy("Stay sharp.", "注意安全。"), npc.x, npc.y - 24);
    }
  }

  function drawTargets(ctx) {
    if (state.mission < 2) return;
    for (const target of state.targets) {
      if (!isVisible(target)) continue;
      ctx.save();
      ctx.translate(target.x, target.y);
      ctx.globalAlpha = target.hit ? 0.3 : 1;
      ctx.fillStyle = "#2b3035";
      ctx.fillRect(-2, 8, 4, 18);
      ctx.fillStyle = "#eee7d4";
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#c75b4e";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, 0, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#c75b4e";
      ctx.beginPath();
      ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawProjectiles(ctx) {
    for (const projectile of state.projectiles) {
      if (!isVisible(projectile, 20)) continue;
      ctx.save();
      ctx.translate(projectile.x, projectile.y);
      ctx.rotate(projectile.angle);
      ctx.fillStyle = "#f7e7bd";
      ctx.beginPath();
      ctx.moveTo(6, 0);
      ctx.lineTo(-4, -3);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-4, 3);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    for (const particle of state.particles) {
      if (!isVisible(particle, 20)) continue;
      ctx.globalAlpha = clamp(particle.life / particle.maxLife, 0, 1);
      ctx.fillStyle = particle.color;
      ctx.fillRect(particle.x - 2, particle.y - 2, 4, 4);
    }
    ctx.globalAlpha = 1;
  }

  function drawMinimap(ctx) {
    const width = 136;
    const height = 92;
    const x = VIEW.width - width - 18;
    const y = VIEW.height - height - 18;
    const scaleX = width / WORLD.width;
    const scaleY = height / WORLD.height;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "rgba(10, 15, 20, 0.82)";
    ctx.fillRect(x, y, width, height);
    ctx.strokeStyle = "rgba(241, 244, 247, 0.2)";
    ctx.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
    ctx.strokeStyle = "rgba(212, 216, 217, 0.35)";
    ctx.lineWidth = 4;
    for (const road of verticalRoads) {
      ctx.beginPath();
      ctx.moveTo(x + road * scaleX, y);
      ctx.lineTo(x + road * scaleX, y + height);
      ctx.stroke();
    }
    for (const road of horizontalRoads) {
      ctx.beginPath();
      ctx.moveTo(x, y + road * scaleY);
      ctx.lineTo(x + width, y + road * scaleY);
      ctx.stroke();
    }
    const focus = state.player.inVehicle ? state.car : state.player;
    ctx.fillStyle = "#f2f5fa";
    ctx.beginPath();
    ctx.arc(x + focus.x * scaleX, y + focus.y * scaleY, 3.5, 0, Math.PI * 2);
    ctx.fill();
    const destination = state.mission === 1 ? CHECKPOINT : state.mission === 3 ? RETURN_POINT : null;
    if (destination) {
      ctx.fillStyle = state.mission === 1 ? "#d9a441" : "#8db1ff";
      ctx.beginPath();
      ctx.arc(x + destination.x * scaleX, y + destination.y * scaleY, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawCanvasHud(ctx) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "rgba(9, 14, 19, 0.82)";
    ctx.fillRect(18, 18, 176, 52);
    ctx.strokeStyle = "rgba(243, 245, 247, 0.16)";
    ctx.strokeRect(18.5, 18.5, 175, 51);
    ctx.fillStyle = "#d9a441";
    ctx.font = "700 10px system-ui, sans-serif";
    ctx.fillText("MIDTOWN TEST DISTRICT", 30, 37);
    ctx.fillStyle = "#f2f5fa";
    ctx.font = "600 13px system-ui, sans-serif";
    const mode = state.player.inVehicle
      ? copy(`DRIVING · ${Math.round(Math.abs(state.car.speed) * 0.18)} MPH`, `驾驶 · ${Math.round(Math.abs(state.car.speed) * 0.18)} 英里/时`)
      : copy("ON FOOT · PAPER ROUNDS", "步行 · 纸弹训练");
    ctx.fillText(mode, 30, 57);

    const objective = objectiveText();
    ctx.font = "600 11px system-ui, sans-serif";
    const maxWidth = 390;
    const measured = Math.min(maxWidth, ctx.measureText(objective).width + 30);
    ctx.fillStyle = "rgba(9, 14, 19, 0.82)";
    ctx.fillRect(VIEW.width * 0.5 - measured * 0.5, 18, measured, 32);
    ctx.strokeStyle = "rgba(243, 245, 247, 0.16)";
    ctx.strokeRect(VIEW.width * 0.5 - measured * 0.5 + 0.5, 18.5, measured - 1, 31);
    ctx.fillStyle = "#f2f5fa";
    ctx.textAlign = "center";
    ctx.fillText(objective, VIEW.width * 0.5, 39);

    if (state.statusTimer > 0 && state.status) {
      ctx.fillStyle = "rgba(9, 14, 19, 0.88)";
      ctx.fillRect(VIEW.width * 0.5 - 220, VIEW.height - 58, 440, 32);
      ctx.fillStyle = "#f2f5fa";
      ctx.font = "500 12px system-ui, sans-serif";
      ctx.fillText(state.status, VIEW.width * 0.5, VIEW.height - 37);
    }
    ctx.restore();
  }

  function drawMenu(ctx) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const gradient = ctx.createLinearGradient(0, 0, VIEW.width, VIEW.height);
    gradient.addColorStop(0, "rgba(6, 11, 16, 0.2)");
    gradient.addColorStop(1, "rgba(6, 11, 16, 0.82)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, VIEW.width, VIEW.height);
    ctx.fillStyle = "#d9a441";
    ctx.font = "700 12px system-ui, sans-serif";
    ctx.letterSpacing = "0.12em";
    ctx.fillText("ORIGINAL PLAYABLE PROTOTYPE", 54, 76);
    ctx.fillStyle = "#f2f5fa";
    ctx.font = "400 52px Georgia, serif";
    ctx.fillText("Borough Run", 52, 137);
    ctx.fillStyle = "rgba(242, 245, 250, 0.75)";
    ctx.font = "400 17px system-ui, sans-serif";
    ctx.fillText(copy("One block. One cab. A city system in motion.", "一个街区，一辆出租车，一套正在运转的城市系统。"), 55, 174);
    ctx.font = "600 12px system-ui, sans-serif";
    ctx.fillStyle = "rgba(242, 245, 250, 0.62)";
    ctx.fillText("WASD / ARROWS  MOVE", 56, 433);
    ctx.fillText("E / ENTER  INTERACT", 235, 433);
    ctx.fillText("CLICK / SPACE  FIRE", 422, 433);
    ctx.fillText("F  FULLSCREEN", 612, 433);
    ctx.fillText("P / ESC  PAUSE", 757, 433);
    ctx.restore();
  }

  function drawPause(ctx) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "rgba(5, 9, 13, 0.72)";
    ctx.fillRect(0, 0, VIEW.width, VIEW.height);
    ctx.fillStyle = "#f2f5fa";
    ctx.textAlign = "center";
    ctx.font = "400 42px Georgia, serif";
    ctx.fillText(copy("Paused", "已暂停"), VIEW.width * 0.5, VIEW.height * 0.5 - 12);
    ctx.fillStyle = "rgba(242, 245, 250, 0.7)";
    ctx.font = "500 13px system-ui, sans-serif";
    ctx.fillText(copy("Press P or Escape to return to the district.", "按 P 或 Esc 返回街区。"), VIEW.width * 0.5, VIEW.height * 0.5 + 22);
    ctx.restore();
  }

  function render() {
    const shakeX = camera.shake > 0.15 ? Math.sin(state.elapsed * 137) * camera.shake * 0.5 : 0;
    const shakeY = camera.shake > 0.15 ? Math.cos(state.elapsed * 173) * camera.shake * 0.5 : 0;

    context.save();
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, VIEW.width, VIEW.height);
    context.fillStyle = "#242b31";
    context.fillRect(0, 0, VIEW.width, VIEW.height);
    context.translate(-camera.x + shakeX, -camera.y + shakeY);

    drawRoads(context);
    drawPark(context);
    drawBuildings(context);

    if (state.mission === 1) drawCheckpoint(context, CHECKPOINT, "#d9a441", copy("CHECKPOINT", "检查点"));
    if (state.mission === 3 && !state.completed) drawCheckpoint(context, RETURN_POINT, "#8db1ff", copy("RETURN", "返回"));

    drawTargets(context);
    for (const vehicle of state.traffic) drawVehicle(context, vehicle, false);
    drawVehicle(context, state.car, true);
    for (const npc of state.npcs) drawNpc(context, npc);
    drawPlayer(context);
    drawProjectiles(context);
    context.restore();

    if (state.screen !== "menu") drawMinimap(context);
    if (state.screen === "menu") drawMenu(context);
    if (state.screen === "paused") drawPause(context);

    if (state.impactFlash > 0) {
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = `rgba(230, 170, 78, ${state.impactFlash})`;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.restore();
    }

    updateHud();
  }

  function updateHud() {
    const mode = state.player && state.player.inVehicle ? copy("Driving", "驾驶") : copy("On foot", "步行");
    if (dom.hudState) dom.hudState.textContent = mode;
    if (dom.hudScore) dom.hudScore.textContent = String(state.score);
    if (dom.hudHealth) dom.hudHealth.textContent = `${state.player ? state.player.health : 100}%`;
    if (dom.hudAmmo) dom.hudAmmo.textContent = "∞";
    if (dom.hudObjective) dom.hudObjective.textContent = objectiveText();
    if (dom.liveStatus) {
      dom.liveStatus.textContent = state.screen === "menu"
        ? copy("Ready", "准备就绪")
        : state.screen === "paused"
          ? copy("Paused", "已暂停")
          : state.completed
            ? copy("Free explore", "自由探索")
            : copy("Running", "运行中");
    }
    if (dom.pause) {
      dom.pause.textContent = state.screen === "paused" ? copy("Resume", "继续") : copy("Pause", "暂停");
      dom.pause.setAttribute("aria-pressed", state.screen === "paused" ? "true" : "false");
    }
  }

  function syncOverlay() {
    const showStart = state.screen === "menu";
    if (dom.overlay) {
      dom.overlay.hidden = !showStart;
      dom.overlay.setAttribute("aria-hidden", showStart ? "false" : "true");
    }
    const showPause = state.screen === "paused";
    if (dom.pauseOverlay) {
      dom.pauseOverlay.hidden = !showPause;
      dom.pauseOverlay.setAttribute("aria-hidden", showPause ? "false" : "true");
    }
  }

  function startGame() {
    if (state.screen === "menu") {
      state.screen = "playing";
      state.status = copy("Find the cab. The district is live.", "找到出租车，街区已经开始运转。");
      state.statusTimer = 2.6;
    } else if (state.screen === "paused") {
      state.screen = "playing";
    }
    syncOverlay();
    canvas.focus({ preventScroll: true });
    lastFrame = performance.now();
    render();
  }

  function togglePause() {
    if (state.screen === "menu") return;
    state.screen = state.screen === "paused" ? "playing" : "paused";
    keys.clear();
    touchKeys.clear();
    syncOverlay();
    render();
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await (dom.fullscreenTarget || root).requestFullscreen();
    } catch (_) {
      setStatus("Fullscreen is unavailable in this browser.", "当前浏览器无法进入全屏。", 2);
    }
  }

  function resizeCanvas() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bounds = canvas.getBoundingClientRect();
    const cssAspect = bounds.width > 0 && bounds.height > 0 ? bounds.width / bounds.height : 16 / 9;
    VIEW.height = 540;
    VIEW.width = Math.round(VIEW.height * clamp(cssAspect, 0.64, 16 / 9));
    canvas.width = Math.round(VIEW.width * dpr);
    canvas.height = Math.round(VIEW.height * dpr);
    updateCamera(1);
    render();
  }

  function handlePointerPosition(event) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointer.x = ((event.clientX - rect.left) / rect.width) * VIEW.width;
    pointer.y = ((event.clientY - rect.top) / rect.height) * VIEW.height;
    pointer.inside = pointer.x >= 0 && pointer.y >= 0 && pointer.x <= VIEW.width && pointer.y <= VIEW.height;
    if (dom.crosshair) {
      dom.crosshair.style.left = `${clamp((event.clientX - rect.left) / rect.width, 0, 1) * 100}%`;
      dom.crosshair.style.top = `${clamp((event.clientY - rect.top) / rect.height, 0, 1) * 100}%`;
    }
  }

  function handleKeyDown(event) {
    const code = event.code;
    const gameKeys = [
      "KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
      "ShiftLeft", "ShiftRight", "Space", "KeyE", "Enter", "KeyP", "Escape", "KeyF", "KeyR"
    ];
    if (!gameKeys.includes(code)) return;

    if (state.screen !== "menu" || code === "Enter") event.preventDefault();
    if (event.repeat && ["KeyE", "Enter", "KeyP", "Escape", "KeyF", "KeyR"].includes(code)) return;

    if (state.screen === "menu" && code === "Enter") {
      startGame();
      return;
    }
    if (code === "KeyP" || code === "Escape") {
      togglePause();
      return;
    }
    if (code === "KeyF") {
      toggleFullscreen();
      return;
    }
    if (code === "KeyR") {
      resetGame(true);
      return;
    }
    if (code === "KeyE" || code === "Enter") queued.interact = true;
    keys.add(code);
  }

  function handleKeyUp(event) {
    keys.delete(event.code);
  }

  function bindControls() {
    dom.start?.addEventListener("click", startGame);
    dom.pause?.addEventListener("click", togglePause);
    dom.resume?.addEventListener("click", togglePause);
    dom.restart?.addEventListener("click", () => resetGame(true));
    dom.fullscreen?.addEventListener("click", toggleFullscreen);

    canvas.addEventListener("pointermove", handlePointerPosition);
    canvas.addEventListener("pointerenter", (event) => {
      pointer.inside = true;
      handlePointerPosition(event);
    });
    canvas.addEventListener("pointerleave", () => {
      pointer.inside = false;
    });
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      handlePointerPosition(event);
      if (state.screen === "menu") startGame();
      else queued.fire = true;
      canvas.focus({ preventScroll: true });
    });
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());

    window.addEventListener("keydown", handleKeyDown, { passive: false });
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", () => {
      keys.clear();
      touchKeys.clear();
    });
    window.addEventListener("resize", resizeCanvas);
    document.addEventListener("fullscreenchange", resizeCanvas);

    document.querySelectorAll("[data-city-game-control]").forEach((control) => {
      const action = control.getAttribute("data-city-game-control");
      if (!action) return;
      const press = (event) => {
        event.preventDefault();
        if (action === "interact") queued.interact = true;
        else if (action === "fire") queued.fire = true;
        else touchKeys.add(action);
      };
      const release = (event) => {
        event.preventDefault();
        touchKeys.delete(action);
      };
      control.addEventListener("pointerdown", press);
      control.addEventListener("pointerup", release);
      control.addEventListener("pointercancel", release);
      control.addEventListener("pointerleave", release);
    });
  }

  function animationFrame(now) {
    if (!manualClock) {
      const elapsed = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));
      lastFrame = now;
      accumulator += elapsed;
      while (accumulator >= FIXED_DT) {
        step(FIXED_DT);
        accumulator -= FIXED_DT;
      }
    }
    render();
    rafId = window.requestAnimationFrame(animationFrame);
  }

  function gameStateText() {
    const focus = state.player.inVehicle ? state.car : state.player;
    const visibleNpcs = state.npcs
      .filter((npc) => isVisible(npc, 30))
      .map((npc) => ({ id: npc.id, x: Math.round(npc.x), y: Math.round(npc.y), state: npc.state }));
    return JSON.stringify({
      coordinate_system: "world origin top-left; +x east/right; +y south/down; positions are prototype world units",
      screen: state.screen,
      mode: state.player.inVehicle ? "driving" : "on_foot",
      mission: {
        step: state.mission,
        objective: objectiveText(),
        targets_hit: state.targetsHit,
        completed: state.completed
      },
      player: {
        x: Math.round(state.player.x),
        y: Math.round(state.player.y),
        vx: Math.round(state.player.vx),
        vy: Math.round(state.player.vy),
        health: state.player.health,
        in_vehicle: state.player.inVehicle
      },
      vehicle: {
        x: Math.round(state.car.x),
        y: Math.round(state.car.y),
        speed: Math.round(state.car.speed),
        heading_radians: Number(state.car.angle.toFixed(2)),
        occupied: state.car.occupied,
        distance_from_player: Math.round(distance(state.player, state.car))
      },
      focus: { x: Math.round(focus.x), y: Math.round(focus.y) },
      active_targets: state.targets.filter((target) => !target.hit).map((target) => ({ id: target.id, x: target.x, y: target.y })),
      visible_npcs: visibleNpcs,
      projectiles: state.projectiles.map((projectile) => ({ x: Math.round(projectile.x), y: Math.round(projectile.y), life: Number(projectile.life.toFixed(2)) })),
      score: state.score,
      status: state.statusTimer > 0 ? state.status : ""
    });
  }

  window.render_game_to_text = gameStateText;
  window.advanceTime = function (milliseconds) {
    manualClock = true;
    const steps = Math.max(1, Math.round(milliseconds / (1000 / 60)));
    for (let i = 0; i < steps; i += 1) step(FIXED_DT);
    render();
  };

  createWorld();
  resetGame(false);
  bindControls();
  resizeCanvas();
  rafId = window.requestAnimationFrame(animationFrame);

  window.addEventListener("beforeunload", () => {
    window.cancelAnimationFrame(rafId);
  }, { once: true });
})();
