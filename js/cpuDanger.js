import { gameGrid } from "./gameState.js";
import { getReachableTiles } from "./pathfinding.js";
import { getAttackTiles } from "./menus/targeting.js";
import { calculateCombat, canUseWeapon, isWeapon, isBrave } from "./combat.js";
import { isImmobile } from "./status.js";
import { isLord } from "./strongholds.js";

// Cost in movement points of taking 100% of current HP in expected damage.
const FRONT_WEIGHT = 2;
const SUPPORT_WEIGHT = 6;
const LORD_WEIGHT = 10;
const LIKELY_DEATH = 0.7;   // expected damage / HP that adds a second penalty
const MAX_ATTACKERS = 4;    // enemies counted against one tile

const keyOf = p => `${p.x},${p.y}`;

// The enemy's best expected hit on `unit` standing on `tile`.
function bestBlow(enemy, unit, tile) {
  const weapons = [...(enemy.inventory ?? [])];

  if (enemy.inBallista) weapons.push(enemy.equippedWeapon);

  let best = { expected: 0, max: 0 };

  for (const weapon of weapons) {
    if (!isWeapon(weapon) || !canUseWeapon(enemy, weapon).usable) continue;

    const r = calculateCombat(enemy, unit, weapon, tile, unit.equippedWeapon);
    const strikes = (isBrave(weapon) ? 2 : 1) *
      (r.attackerAS >= r.defenderAS + 4 ? 2 : 1);
    const expected = r.damage * r.hit / 100 * strikes;

    if (expected > best.expected) {
      best = { expected, max: r.damage * strikes };
    }
  }

  return best;
}

export function createDangerMap(team, isStationary) {
  const threats = new Map();   // tile -> enemies that can hit it
  const cache = new Map();     // unit -> enemy -> terrain -> blow

  gameGrid.forEach((row, y) => row.forEach((tile, x) => {
    const enemy = tile.unit;

    if (!enemy || enemy.team === team || enemy.hp <= 0 || isImmobile(enemy)) {
      return;
    }

    const moves = isStationary(enemy) ? [] : getReachableTiles(x, y, enemy);

    for (const reach of getAttackTiles(enemy, [{ x, y }, ...moves])) {
      const key = keyOf(reach);

      if (!threats.has(key)) threats.set(key, []);
      threats.get(key).push(enemy);
    }
  }));

  function blow(enemy, unit, tile) {
    if (!cache.has(unit)) cache.set(unit, new Map());

    const byEnemy = cache.get(unit);

    if (!byEnemy.has(enemy)) byEnemy.set(enemy, new Map());

    const byTerrain = byEnemy.get(enemy);

    if (!byTerrain.has(tile.name)) {
      byTerrain.set(tile.name, bestBlow(enemy, unit, tile));
    }

    return byTerrain.get(tile.name);
  }

  return {
    cost(unit, spot, support) {
      const tile = gameGrid[spot.y][spot.x];
      const blows = (threats.get(keyOf(spot)) ?? [])
        .filter(enemy => enemy.hp > 0)
        .map(enemy => blow(enemy, unit, tile))
        .sort((a, b) => b.expected - a.expected)
        .slice(0, MAX_ATTACKERS);

      const expected = blows.reduce((sum, b) => sum + b.expected, 0);
      const max = blows.reduce((sum, b) => sum + b.max, 0);
      const hp = Math.max(1, unit.hp);
      const lord = isLord(unit);
      const weight = lord ? LORD_WEIGHT : support ? SUPPORT_WEIGHT : FRONT_WEIGHT;

      let cost = weight * Math.min(1.5, expected / hp);

      // The Lord also respects the unlucky case where everything hits.
      if (expected >= hp * LIKELY_DEATH || (lord && max >= hp)) cost += weight;

      return cost;
    }
  };
}