import { gameGrid, getUnitPosition } from "./gameState.js";
import { getDistanceMap } from "./pathfinding.js";
import { canOpenDoors } from "./doors.js";
import { isImmobile } from "./status.js";
import { isLord } from "./strongholds.js";

// ---- settings ----
const CAPTURE_ENEMY_FORTS = true;
// Lower weight = more attractive.
const WEIGHT = { neutral: 0.6, cave: 0.9, fort: 1.0, throne: 1.5 };
const CAPACITY = { neutral: 2, cave: 2, fort: 3, throne: 4 };
const CROWD_COST = 5;       // per unit already heading there
const OVERFLOW_COST = 20;   // per unit over capacity
const DEFENDED_COST = 2;    // per enemy near the goal
const SWITCH_RATIO = 0.6;   // switch if a goal scores this much better
const STALL_TURNS = 4;      // turns without progress before giving up
const SKIP_TURNS = 3;

const AVOID_RADIUS = 4;
const AVOID_COST = 1.5;     // movement points per nearby enemy
const MAX_STACK = 4;
const FLANK_SHARE = 0.4;
const MIN_FRONT = 3;        // direct units needed before anyone flanks

const MAX_DEFENDERS = 4;    // per threatened fort
const DEFEND_SHARE = 0.5;   // never more than this share of the army
const DEFEND_RANGE = 20;

const keyOf = (x, y) => `${x},${y}`;

function kindOf(spot, team) {
  const tile = gameGrid[spot.y]?.[spot.x];

  if (!tile || tile.owner === team) return null;
  if (tile.name === "Fort") {
    if (tile.owner == null) return "neutral";
    return CAPTURE_ENEMY_FORTS ? "fort" : null;
  }
  if (tile.owner == null) return null;
  if (tile.name === "Cave") return "cave";
  if (tile.name === "Throne") return "throne";

  return null;
}

// Rebuilt at the start of every CPU turn.
export function createGoalContext(team) {
  const objectives = [];
  const density = new Map();

  gameGrid.forEach((row, y) => row.forEach((tile, x) => {
    if (kindOf({ x, y }, team)) objectives.push({ x, y });

    const unit = tile.unit;

    if (!unit || unit.team === team || isImmobile(unit)) return;

    for (let dy = -AVOID_RADIUS; dy <= AVOID_RADIUS; dy++) {
      const span = AVOID_RADIUS - Math.abs(dy);

      for (let dx = -span; dx <= span; dx++) {
        const key = keyOf(x + dx, y + dy);

        density.set(key, (density.get(key) ?? 0) + 1);
      }
    }
  }));

  return {
    objectives,
    enemiesNear: (x, y) => density.get(keyOf(x, y)) ?? 0,
    load: new Map(),
    flankMaps: new Map(),
    defenders: new Map()
  };
}

function claim(ctx, goal, amount) {
  if (!goal) return;

  const key = keyOf(goal.x, goal.y);

  ctx.load.set(key, Math.max(0, (ctx.load.get(key) ?? 0) + amount));
}

function score(unit, position, goal, ctx, danger) {
  const kind = kindOf(goal, unit.team);
  const key = keyOf(goal.x, goal.y);

  if (!kind || danger.has(key) || unit.plan.skip?.[key] > 0) return Infinity;
  if (isLord(unit) && kind !== "throne") return Infinity;

  const d = ctx.mapTo(unit, goal).get(keyOf(position.x, position.y));

  if (d === undefined) return Infinity;

  const load = ctx.load.get(key) ?? 0;

  return (d + 4) * WEIGHT[kind] +
    load * CROWD_COST +
    Math.max(0, load + 1 - CAPACITY[kind]) * OVERFLOW_COST +
    ctx.enemiesNear(goal.x, goal.y) * DEFENDED_COST;
}

// Keeps the unit's goal unless it is invalid or a far better one exists.
export function ensureGoal(unit, position, ctx, danger = new Set()) {
  const plan = unit.plan;

  claim(ctx, plan.goal, -1);
  
  // After a door opens, take any better goal and retry skipped ones.
  const ratio = plan.recheck ? 1 : SWITCH_RATIO;

  if (plan.recheck) delete plan.skip;
  delete plan.recheck;

  let best = null;
  let bestScore = Infinity;

  for (const goal of ctx.objectives) {
    const value = score(unit, position, goal, ctx, danger);

    if (value < bestScore) {
      best = goal;
      bestScore = value;
    }
  }

  const current = plan.goal
    ? score(unit, position, plan.goal, ctx, danger)
    : Infinity;

  if (current === Infinity || bestScore < current * ratio) {
    plan.goal = best ? { x: best.x, y: best.y } : null;
    plan.idle = 0;
    delete plan.best;
  }

  claim(ctx, plan.goal, 1);

  return plan.goal;
}

// New spawns have no goal, so they get one here before acting.
export function assignGoals(units, ctx) {
  for (const unit of units) claim(ctx, unit.plan.goal, 1);

  const ordered = [...units].sort((a, b) => !a.plan.goal - !b.plan.goal);

  for (const unit of ordered) {
    const plan = unit.plan;

    for (const key of Object.keys(plan.skip ?? {})) {
      if (--plan.skip[key] <= 0) delete plan.skip[key];
    }

    // Damage taken since last turn means it has been fighting.
    if (unit.hp < plan.hp) plan.idle = 0;
    plan.hp = unit.hp;

    ensureGoal(unit, getUnitPosition(unit), ctx);
  }
}

export function markActive(unit) {
  if (unit.plan) unit.plan.idle = 0;
}

export function trackProgress(unit, ctx) {
  const plan = unit.plan;
  const position = getUnitPosition(unit);

  if (!plan?.goal || !position) return;

  const d = ctx.mapTo(unit, plan.goal).get(keyOf(position.x, position.y));

  if (d !== undefined && d < (plan.best ?? Infinity)) {
    plan.best = d;
    plan.idle = 0;
    return;
  }

  plan.idle = (plan.idle ?? 0) + 1;

  if (plan.idle >= STALL_TURNS) {
    (plan.skip ??= {})[keyOf(plan.goal.x, plan.goal.y)] = SKIP_TURNS;
    plan.goal = null;
  }
}

// Most units push straight in; some go around.
export function assignStyles(units) {
  const army = units.filter(unit => !isLord(unit));
  let push = army.filter(unit => unit.plan.style === "push").length;
  let flank = army.filter(unit => unit.plan.style === "flank").length;

  for (const unit of army) {
    const plan = unit.plan;

    if (!plan.style) {
      const around =
        push >= MIN_FRONT && flank < (push + flank + 1) * FLANK_SHARE;

      plan.style = around ? "flank" : "push";
      if (around) flank++;
      else push++;
    } else if (plan.style === "flank" && push < MIN_FRONT) {
      plan.style = "push";
      push++;
      flank--;
    }
  }
}

// Flankers use a distance map that makes crowded ground expensive.
export function getRoute(unit, ctx, goal) {
  if (unit.plan?.style !== "flank") return null;

  const penalty = (x, y) =>
    Math.min(MAX_STACK, ctx.enemiesNear(x, y)) * AVOID_COST;

  const key =
    `${unit.terrFactor}|${unit.move}|${canOpenDoors(unit)}|${goal.x},${goal.y}`;

  if (!ctx.flankMaps.has(key)) {
    ctx.flankMaps.set(
      key, getDistanceMap(unit, goal.x, goal.y, true, penalty)
    );
  }

  return { map: ctx.flankMaps.get(key), penalty };
}

export function assignDefenders(candidates, ctx) {
  const free = new Set(candidates);
  let budget = Math.ceil(candidates.length * DEFEND_SHARE);

  const threats = [...ctx.threats]
    .sort((a, b) => a.enemies[0].d - b.enemies[0].d);

  for (const threat of threats) {
    const need = Math.min(MAX_DEFENDERS, threat.enemies.length + 1, budget);

    [...free]
      .map(unit => {
        const p = getUnitPosition(unit);

        return { unit, d: ctx.mapTo(unit, threat.fort).get(keyOf(p.x, p.y)) };
      })
      .filter(entry => entry.d !== undefined && entry.d <= DEFEND_RANGE)
      .sort((a, b) => a.d - b.d)
      .slice(0, need)
      .forEach(({ unit }) => {
        ctx.defenders.set(unit, threat);
        free.delete(unit);
        budget--;
      });
  }
}