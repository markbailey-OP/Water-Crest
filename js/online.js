import { side } from "./gameState.js";
import { getHumanTeams } from "./cpu.js";
import { serializeGame } from "./saveGame.js";

const firebaseConfig = {
  apiKey: "AIzaSyCvjac4b7uQUqzGjt8g9tRdcg_PyOqpq3M",
  authDomain: "water-crest.firebaseapp.com",
  databaseURL: "https://water-crest-default-rtdb.firebaseio.com",
  projectId: "water-crest",
  storageBucket: "water-crest.firebasestorage.app",
  messagingSenderId: "26081786012",
  appId: "1:26081786012:web:b86be16edab5d572f5d559"
};
const SDK = "https://www.gstatic.com/firebasejs/13.5.1/firebase-";

let fb = null, loading = null, active = null, sent = false;

export const isOnline = () => active !== null;
export const currentUser = () => fb?.auth.currentUser ?? null;

// Loaded only when needed, so the game still runs without it.
export function loadFirebase() {
  return loading ??= Promise.all(
    ["app", "auth", "database"].map(n => import(`${SDK}${n}.js`))
  ).then(async ([app, a, d]) => {
    const instance = app.initializeApp(firebaseConfig);

    fb = { a, d, auth: a.getAuth(instance), db: d.getDatabase(instance) };
    await fb.auth.authStateReady();
  }).catch(error => { loading = null; throw error; });
}

export const signIn = () =>
  fb.a.signInWithPopup(fb.auth, new fb.a.GoogleAuthProvider());

const at = path => fb.d.ref(fb.db, path);
const read = async path => (await fb.d.get(at(path))).val();

export async function createGame() {
  const id = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
  const uid = currentUser().uid;
  const teams = getHumanTeams();

  await fb.d.set(at(`games/${id}`), {
    host: uid,
    teams: Object.fromEntries(teams.map(t => [`t${t}`, true])),
    seats: { [`t${teams[0]}`]: uid },
    turn: `t${side}`,
    state: JSON.stringify(serializeGame())
  });
  await fb.d.set(at(`userGames/${uid}/${id}`), true);
  active = id;
  return id;
}

export async function listGames() {
  const uid = currentUser().uid;
  const ids = Object.keys(await read(`userGames/${uid}`) ?? {});

  return Promise.all(ids.map(async id => {
    const turn = await read(`games/${id}/turn`);
    const owner = await read(`games/${id}/seats/${turn}`);

    return { id, mine: owner === uid };
  }));
}

export async function joinGame(id) {
  const uid = currentUser().uid;
  const teams = Object.keys(await read(`games/${id}/teams`) ?? {});
  const seats = await read(`games/${id}/seats`) ?? {};

  if (!teams.length) throw new Error("No game with that code.");

  if (!Object.values(seats).includes(uid)) {
    const open = teams.find(t => !seats[t]);

    if (!open) throw new Error("That game is full.");
    await fb.d.set(at(`games/${id}/seats/${open}`), uid);
  }

  await fb.d.set(at(`userGames/${uid}/${id}`), true);
}

export async function openGame(id) {
  const data = JSON.parse(await read(`games/${id}/state`));

  active = data.replay?.result ? null : id;
  sent = false;
  return data;
}

export async function uploadTurn(team) {
  if (sent) return;

  await fb.d.update(at(`games/${active}`), {
    turn: `t${team}`,
    state: JSON.stringify(serializeGame())
  });
  sent = true;
}
