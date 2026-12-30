import { pushInputContext, popInputContext } from "../input.js";
import { MAX_INVENTORY, equipNextAvailableWeapon } from "../inventory.js";
import { escapeHtml } from "../utils.js";
import { isCpuSide } from "../cpu.js";
import { isBraceItem } from "./itemResolution.js";

// What the CPU loses by dropping an item.
function keepValue(item) {
  if (isBraceItem(item) || item.rank === null) return Infinity;

  const worth = Number.isFinite(item.worth) ? item.worth : 0;

  return item.maxUses > 0 && Number.isFinite(item.uses)
    ? worth * item.uses / item.maxUses
    : worth;
}

// Resolves with the inventory index the player picks. There is no backing out.
function chooseDiscard(unit) {
  return new Promise(resolve => {
    const menu = document.createElement("div");
    const count = unit.inventory.length;
    let index = count - 1;

    menu.id = "discardMenu";
    (document.getElementById("gameArea") ?? document.body).appendChild(menu);

    const render = () => {
      menu.innerHTML = `
        <h3>${escapeHtml(unit.name)}: discard one</h3>
        ${unit.inventory.map((item, i) => `
          <button type="button" data-index="${i}"
                  class="${i === index ? "menu-option-selected" : ""}">
            ${escapeHtml(item.name)}
            (${escapeHtml(item.uses ?? "?")}/${escapeHtml(item.maxUses ?? "?")})
          </button>`).join("")}
      `;
    };

    const move = step => {
      index = (index + step + count) % count;
      render();
    };

    const done = choice => {
      popInputContext(context);
      menu.remove();
      resolve(choice);
    };

    const context = pushInputContext({
      up: () => move(-1),
      left: () => move(-1),
      down: () => move(1),
      right: () => move(1),
      select: () => done(index),
      back() {},
      lt() {},
      rt() {}
    });

    menu.addEventListener("click", event => {
      const button = event.target.closest("button[data-index]");

      if (button) done(Number(button.dataset.index));
    });

    render();
  });
}

// Trims a living unit back to the inventory limit.
export async function resolveOverflow(unit) {
  while (unit?.hp > 0 && unit.inventory.length > MAX_INVENTORY) {
    let index;

    if (isCpuSide(unit.team)) {
      const values = unit.inventory.map(keepValue);

      index = values.indexOf(Math.min(...values));
    } else {
      index = await chooseDiscard(unit);
    }

    const [item] = unit.inventory.splice(index, 1);

    item.equipped = false;
    if (unit.equippedWeapon === item) unit.equippedWeapon = null;

    equipNextAvailableWeapon(unit);
  }
}