import { gameGrid, getUnitPosition } from "./gameState.js";
import { getWeaponsInRange } from "./menus/targeting.js";
import { buildCombatPreview } from "./menus/combatPreview.js";
import { halvesHp } from "./combat.js";
import { killValue } from "./stats.js";
import { isGameOver } from "./victory.js";

const MIN_KILL_CHANCE = 0.7;   // needed before anyone commits
const MAX_ATTACKERS = 4;
const MAX_DIE_CHANCE = 0.35;   // per attacker
const CROWD_COST = 15;   // value lost for taking a tile others need

const keyOf = p => `${p.x},${p.y}`;
const distanceTo = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

// Spreads of total damage (capped at hp) -> probability.
function addAttack(spread, option, hp) {
  let result = spread;

  for (let i = 0; i < option.strikes; i++) {
    const next = new Map();
    const add = (dealt, p) => next.set(dealt, (next.get(dealt) ?? 0) + p);

    for (const [dealt, p] of result) {
      add(Math.min(hp, dealt + option.damage), p * option.hit);
      add(dealt, p * (1 - option.hit));
    }

    result = next;
  }

  return result;
}

// Every worthwhile way this attacker can hit the enemy, best first.
function optionsFor(actor, enemy, enemyPos, helpers) {
  const { unit, position, origins, danger } = actor;
  const options = [];

  for (const origin of origins) {
    if (danger.has(keyOf(origin))) continue;

    const distance = distanceTo(origin, enemyPos);
    const weapons = getWeaponsInRange(unit, distance);

    for (const weapon of weapons) {
      const target = {
        type: "unit", name: enemy.name, unit: enemy,
        x: enemyPos.x, y: enemyPos.y, distance, weapons
      };
      const preview = buildCombatPreview(
        { unit, target, destinationX: origin.x, destinationY: origin.y },
        weapon
      );
      const { damage, hit } = preview.result;

      if (damage <= 0 || hit <= 0) continue;

      const outcome = helpers.evaluateExchange(preview, unit, enemy);

      if (outcome.dieChance > MAX_DIE_CHANCE) continue;

      const strikes = halvesHp(weapon) ? 1 : preview.attackerStrikes;
      const spawn = helpers.isSpawnTile(unit, origin.x, origin.y) ? 5 : 0;

      options.push({
        unit, position, origin, target, weapon, preview,
        damage, strikes, hit: hit / 100,
        value: Math.min(enemy.hp, damage * strikes) / enemy.maxHp * 100 *
          hit / 100 - outcome.loss * 0.5 - spawn
      });
    }
  }

  return options.sort((a, b) => b.value - a.value);
}

// The smallest good group that can probably kill this enemy, or null.
function planKill(actors, enemy, enemyPos, helpers) {
  const lists = actors
    .filter(a => distanceTo(a.position, enemyPos) <= a.unit.move + 15)
    .map(a => optionsFor(a, enemy, enemyPos, helpers))
    .filter(list => list.length > 0)
    .sort((a, b) => b[0].value - a[0].value);

  const wanted = new Map();

  for (const list of lists) {
    const keys = new Set(list.map(o => keyOf(o.origin)));

    for (const key of keys) {
      wanted.set(key, (wanted.get(key) ?? 0) + 1 / keys.size);
    }
  }
  
  const group = [];
  const used = new Set();
  let spread = new Map([[0, 1]]);

  for (const list of lists) {
    const score = o => o.value - wanted.get(keyOf(o.origin)) * CROWD_COST;
    const option = list
      .filter(o => !used.has(keyOf(o.origin)))
      .sort((a, b) => score(b) - score(a))[0];

    if (!option) continue;

    group.push(option);
    used.add(keyOf(option.origin));
    spread = addAttack(spread, option, enemy.hp);

    const chance = spread.get(enemy.hp) ?? 0;

    if (chance >= MIN_KILL_CHANCE) {
      const worth = 1 + killValue(enemy);

      return { group, score: chance * worth / group.length };
    }

    if (group.length >= MAX_ATTACKERS) break;
  }

  return null;
}

export async function runFocusFire(team, attackers, helpers) {
  const dangers = new Map();

  while (!isGameOver()) {
    const actors = attackers
      .filter(unit => !unit.hasMoved && getUnitPosition(unit))
      .map(unit => {
        const position = getUnitPosition(unit);

        if (!dangers.has(unit)) {
          dangers.set(unit, helpers.getDangerTiles(unit));
        }

        return {
          unit, position,
          origins: helpers.getTurnOrigins(unit, position).origins,
          danger: dangers.get(unit)
        };
      });

    let best = null;

    gameGrid.forEach((row, y) => row.forEach((tile, x) => {
      const enemy = tile.unit;

      if (!enemy || enemy.team === team) return;

      const plan = planKill(actors, enemy, { x, y }, helpers);

      if (plan && (!best || plan.score > best.score)) best = plan;
    }));

    if (!best) return;

    // Attacks that can't be countered go first.
    const step = [...best.group].sort(
      (a, b) => a.preview.canCounter - b.preview.canCounter || b.value - a.value
    )[0];

    await helpers.executeAttack(step.unit, step.position, step);
    step.unit.hasMoved = true;
  }
}