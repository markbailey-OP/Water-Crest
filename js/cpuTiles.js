import { gameGrid, getUnitPosition } from "./gameState.js";
import { getWeaponsInRange, getItemRange } from "./menus/targeting.js";
import { isWeapon, canUseWeapon } from "./combat.js";
import { createDangerMap } from "./cpuDanger.js";

const MAX_SPOTS = 4;       // units with this many attack tiles or fewer reserve them
const BLOCK_COST = 4;      // movement points for taking a reserved tile
const SCORE_SCALE = 3;     // tile cost -> attack score
const SAFE_SHOT_BONUS = 1.25;

const keyOf = p => `${p.x},${p.y}`;
const distanceTo = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

// Every usable weapon or staff works from 2+ tiles away.
export function isSupport(unit) {
  if (unit.terrFactor === "armor") return false;

  const usable = (unit.inventory ?? []).filter(item =>
    (isWeapon(item) || item.type === "Staff") &&
    canUseWeapon(unit, item).usable
  );

  return usable.length > 0 && usable.every(item =>
    item.type === "Staff" || getItemRange(item)?.max >= 2
  );
}

export function createBoard(team, units, getTurnOrigins, isStationary) {
  const danger = createDangerMap(team, isStationary);
  const enemies = [];
  const wants = new Map();   // tile -> [{ unit, share }]

  gameGrid.forEach((row, y) => row.forEach((tile, x) => {
    if (tile.unit && tile.unit.team !== team) {
      enemies.push({ unit: tile.unit, x, y });
    }
  }));

  for (const unit of units) {
    const position = getUnitPosition(unit);

    if (!position) continue;

    const reach = new Map();
    const hits = distance => {
      if (!reach.has(distance)) {
        reach.set(distance, getWeaponsInRange(unit, distance).length > 0);
      }

      return reach.get(distance);
    };

    const spots = getTurnOrigins(unit, position).origins
      .filter(o => enemies.some(e => hits(distanceTo(o, e))));

    if (spots.length === 0 || spots.length > MAX_SPOTS) continue;

    for (const spot of spots) {
      const key = keyOf(spot);

      if (!wants.has(key)) wants.set(key, []);
      wants.get(key).push({ unit, share: 1 / spots.length });
    }
  }

  return {
    cost(unit, spot) {
      let total = 0;

      for (const want of wants.get(keyOf(spot)) ?? []) {
        if (want.unit !== unit && !want.unit.hasMoved) {
          total += want.share * BLOCK_COST;
        }
      }

      total += danger.cost(unit, spot, isSupport(unit));

      return total;
    }
  };
}

export function attackScore(board, unit, origin, preview, score) {
  if (!board) return score;

  if (isSupport(unit) && !preview.canCounter) score *= SAFE_SHOT_BONUS;

  return score - board.cost(unit, origin) * SCORE_SCALE;
}

// Swaps a move for a nearby tile that makes similar progress but is better placed.
export function refineMove(unit, choice, origins, board, allowed) {
  if (!board || !choice?.map || choice.hold) return choice;
  if (unit.plan?.role === "escort") return choice;

  const value = tile => {
    const d = choice.map.get(keyOf(tile));

    return d === undefined
      ? Infinity
      : d + choice.penalty(tile.x, tile.y) + board.cost(unit, tile);
  };

  let best = choice;
  let bestValue = value(choice);

  for (const tile of origins) {
    if (!allowed(tile)) continue;

    const v = value(tile);

    if (v < bestValue) {
      best = { ...tile, map: choice.map, penalty: choice.penalty };
      bestValue = v;
    }
  }

  return best;
}