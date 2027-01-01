import { gameGrid, gameCursor, sel, side, turn, TEAM_NAMES } from "./gameState.js";
import { pushInputContext, popInputContext } from "./input.js";
import { setSpeedOverride, animMs } from "./settings.js";
import { startMoveAnimation, waitForMoves } from "./sprites.js";
import { setAlert } from "./gameArea.js";
import { currentVision, setViewTeam } from "./fog.js";
import { sleep, showToast } from "./utils.js";
import { getPendingMove, getActiveAttack } from "./menus/attackState.js";
import { animateTerrainStrike } from "./menus/combatAnimation.js";
import { isCpuSide, getHumanTeams, runBerserkUnits } from "./cpu.js";
import { serializeGame } from "./saveGame.js";
import { getGameResult, declareResult } from "./victory.js";
import { isOnline, uploadTurn } from "./online.js";

let state = null;   // null = not playing by file
let last = new Map();
let attack = null;
let playing = false;
let sample = "";
let sampledAt = 0;

export const isByFile = () => state !== null;
export const getSavedResult = () => state?.result ?? null;

const idOf = unit => (unit.rid ??= state.nextId++);

const upload = team => uploadTurn(team).then(
  () => showToast("Turn sent."),
  () => showToast("Send failed. Tap SEND GAME.")
);

export function sendResult() {
  record();
  if (!isCpuSide(side)) state.lastHuman = side;
  if (isOnline()) upload(getHumanTeams().find(t => t !== state.lastHuman));
}

function snapshot() {
  const map = new Map();

  gameGrid.forEach((row, y) => row.forEach(({ unit }, x) => {
    if (!unit) return;

    const { hp, maxHp, team, className, name, lvl, inBallista } = unit;

    map.set(idOf(unit), { x, y, hp, maxHp, team, className, name, lvl, inBallista });
  }));

  return map;
}

export function resetReplay(byFile) {
  state = byFile
    ? { frames: [], base: 0, seen: {}, nextId: 1, lastHuman: null, result: null }
    : null;
  attack = null;
  if (state) last = snapshot();
}

export const getReplaySave = () =>
  state && { ...state, result: getGameResult() };

export function setReplaySave(saved) {
  resetReplay(Array.isArray(saved?.frames));
  if (!state) return;

  Object.assign(state, saved);
  last = snapshot();
}

export function noteAttack(unit, x, y) {
  if (state) attack = { id: idOf(unit), x, y };
}

// Logs whatever changed since the last call.
export function record() {
  if (!state || playing) return;

  const now = snapshot();
  const changes = [];

  for (const [id, after] of now) {
    const before = last.get(id) ?? null;

    if (JSON.stringify(before) !== JSON.stringify(after)) {
      changes.push([id, before, after]);
    }
  }

  for (const [id, before] of last) {
    if (!now.has(id)) changes.push([id, before, null]);
  }

  if (changes.length || attack) state.frames.push({ changes, attack });

  last = now;
  attack = null;
}

// Human turns: record once the board has stopped changing.
export function recordWhenStable() {
  if (
    !state || playing || isCpuSide(side) || sel.bool ||
    getPendingMove() || getActiveAttack() ||
    performance.now() - sampledAt < 300
  ) return;

  sampledAt = performance.now();

  const next = JSON.stringify([...snapshot()]);

  if (next === sample) record();
  else sample = next;
}

function markSeen(team) {
  state.seen[team] = state.base + state.frames.length;

  const oldest = Math.min(...getHumanTeams().map(t => state.seen[t] ?? state.base));

  state.frames.splice(0, oldest - state.base);
  state.base = oldest;
}

// ---------- playback ----------

function straightPath(from, to) {
  const points = [];
  let { x, y } = from;

  while (x !== to.x) points.push({ x: (x += Math.sign(to.x - x)), y });
  while (y !== to.y) points.push({ x, y: (y += Math.sign(to.y - y)) });

  return { points };
}

function focus(spot) {
  const seen = currentVision();

  if (!seen || seen(spot.x, spot.y)) gameCursor.moveToTarget(spot);
}

async function playFrame(frame, ghosts) {
  const moved = [];
  const alerts = [];

  for (const [id, , after] of frame.changes) {
    const ghost = ghosts.get(id);

    if (ghost && after && (ghost.x !== after.x || ghost.y !== after.y)) {
      gameGrid[ghost.y][ghost.x].unit = undefined;
      moved.push([ghost, after]);
    }
  }

  for (const [ghost, after] of moved) {
    const from = { x: ghost.x, y: ghost.y };

    Object.assign(ghost, { x: after.x, y: after.y });
    gameGrid[after.y][after.x].unit = ghost;
    focus(after);
    startMoveAnimation(ghost, from, straightPath(from, after));
  }

  await waitForMoves();

  const attacker = ghosts.get(frame.attack?.id);

  if (attacker) {
    focus(frame.attack);
    await animateTerrainStrike(attacker, frame.attack, "");
  }

  for (const [id, , after] of frame.changes) {
    let ghost = ghosts.get(id);

    if (!after) {
      if (ghost) alerts.push({ text: frame.attack ? "DEFEATED" : "GONE", unit: ghost });
      continue;
    }

    if (!ghost) {
      ghost = { ...after, inventory: [], icon: after.className.slice(0, 2) };
      ghosts.set(id, ghost);
      gameGrid[after.y][after.x].unit = ghost;
    } else if (ghost.hp !== after.hp) {
      const change = after.hp - ghost.hp;

      focus(after);
      alerts.push({ text: change > 0 ? `+${change}` : `${change}`, unit: ghost });
    }

    Object.assign(ghost, after);
  }

  if (alerts.length) {
    setAlert(alerts);
    await sleep(animMs(700));
    setAlert(null);
  }

  for (const [id, , after] of frame.changes) {
    const ghost = ghosts.get(id);

    if (after || !ghost) continue;

    if (gameGrid[ghost.y][ghost.x].unit === ghost) {
      gameGrid[ghost.y][ghost.x].unit = undefined;
    }

    ghosts.delete(id);
  }

  await sleep(animMs(150));
}

async function playUnseen(team) {
  const frames = state.frames.slice(Math.max(0, (state.seen[team] ?? 0) - state.base));

  markSeen(team);
  if (!frames.length) return;

  playing = true;

  // Rewind to where this player last saw the board.
  const view = snapshot();

  for (const frame of [...frames].reverse()) {
    for (const [id, before] of frame.changes) {
      if (before) view.set(id, before);
      else view.delete(id);
    }
  }

  // Set the real units aside and animate stand-ins.
  const real = [];

  gameGrid.flat().forEach(tile => {
    if (tile.unit) real.push([tile, tile.unit]);
    tile.unit = undefined;
  });

  const ghosts = new Map();

  for (const [id, v] of view) {
    const ghost = { ...v, inventory: [], icon: v.className.slice(0, 2) };

    ghosts.set(id, ghost);
    gameGrid[v.y][v.x].unit = ghost;
  }

  const speeds = [["SLOW", 1.5], ["NORMAL", 1], ["2X", 0.5], ["4X", 0.25], ["SKIP", 0]];
  const bar = document.createElement("div");
  let index = 1;
  let skip = false;

  bar.id = "replayBar";
  bar.innerHTML = speeds.map(([label]) => `<button type="button">${label}</button>`).join("");
  document.getElementById("gameArea").appendChild(bar);

  const buttons = [...bar.children];
  const highlight = () => buttons.forEach((b, i) =>
    b.classList.toggle("menu-option-selected", i === index));
  const choose = i => {
    index = i;
    skip = speeds[i][1] === 0;
    setSpeedOverride(speeds[i][1]);
    highlight();
  };
  const step = by => {
    index = (index + by + speeds.length) % speeds.length;
    highlight();
  };

  buttons.forEach((b, i) => b.addEventListener("click", () => choose(i)));

  const context = pushInputContext({
    up: () => step(-1), left: () => step(-1),
    down: () => step(1), right: () => step(1),
    select: () => choose(index),
    back: () => choose(speeds.length - 1),
    lt() {}, rt() {}
  });

  choose(1);

  try {
    for (const frame of frames) {
      if (skip) break;
      await playFrame(frame, ghosts);
    }
  } finally {
    gameGrid.flat().forEach(tile => { tile.unit = undefined; });
    real.forEach(([tile, unit]) => { tile.unit = unit; });
    setAlert(null);
    setSpeedOverride(null);
    popInputContext(context);
    bar.remove();
    playing = false;
  }
}

export async function startTurn() {
  const { result, lastHuman } = state;
  const viewer = result
    ? getHumanTeams().find(t => t !== lastHuman) ?? side
    : side;

  setViewTeam(viewer);
  await playUnseen(viewer);

  if (result) declareResult(result);
  else await runBerserkUnits(side);
}

// ---------- ending a turn and sending ----------

export function noteHumanEnd(team) {
  if (state) state.lastHuman = team;
}

export const needsHandoff = () =>
  state !== null && state.lastHuman !== null && side !== state.lastHuman;

export async function sendGame() {
  const name = `watermarks-turn${turn}-${TEAM_NAMES[side].toLowerCase()}.txt`;
  const file = new File([JSON.stringify(serializeGame())], name, { type: "text/plain" });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }

  const link = document.createElement("a");

  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function showHandoff() {
  markSeen(state.lastHuman);

  const screen = document.createElement("div");

  screen.id = "handoffScreen";
  screen.innerHTML = `
    <div class="victory-box">
      <h2>${TEAM_NAMES[side]}'s turn</h2>
      <button type="button">SEND GAME</button>
      <button type="button">MAIN MENU</button>
    </div>`;
  document.body.appendChild(screen);

  const buttons = [...screen.querySelectorAll("button")];
  let index = 0;
  const highlight = () => buttons.forEach((b, i) =>
    b.classList.toggle("menu-option-selected", i === index));
  const move = () => { index = 1 - index; highlight(); };

  buttons[0].addEventListener("click", () => isOnline() ? upload(side) : sendGame());
  if (isOnline()) upload(side);
  buttons[1].addEventListener("click", () => location.reload());

  pushInputContext({
    up: move, down: move, left: move, right: move,
    select: () => buttons[index].click(),
    back() {}, lt() {}, rt() {}
  });
  highlight();
}