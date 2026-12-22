import { ballGroup, findWinner, makeCards, makePool, randomCode, shuffle } from "./game.js";
import { loadStore, saveStore } from "./storage.js";
import { RoomGuest, RoomHost } from "./net.js";

/* ============================================================
   Helpers
   ============================================================ */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function cleanName(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 18);
}

function normalizeCode(value) {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
}

function timeAgo(ts) {
  const minutes = Math.round((Date.now() - ts) / 60000);
  if (minutes < 1) return "ahora";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `hace ${Math.round(hours / 24)} d`;
}

/* ============================================================
   App state
   ============================================================ */

const store = loadStore();

const app = {
  role: null, // 'host' | 'guest'
  code: "",
  net: null,
  room: null,
  connStatus: "idle",
  connPlayers: new Map(), // host: peerId -> clientId
  lastAnimatedBall: null,
  drawTimer: null,
  boardCells: new Map(),
  winShownFor: null,
  reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
};

const SCREENS = ["home", "lobby", "game"];
let currentScreen = "home";
let hostIdRetries = 0;
let toastTimer = null;

/* ============================================================
   Audio (WebAudio, no assets)
   ============================================================ */

const audio = {
  ctx: null,
  ensure() {
    if (!store.sound) return null;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!this.ctx) this.ctx = new Ctor();
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  },
  tone({ freq = 440, dur = 0.12, type = "sine", gain = 0.05, delay = 0, slide = 0 }) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  },
  ball() {
    this.tone({ freq: 620, dur: 0.09, type: "triangle", gain: 0.045 });
    this.tone({ freq: 930, dur: 0.12, type: "sine", gain: 0.035, delay: 0.05 });
  },
  win() {
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      this.tone({ freq, dur: 0.22, type: "triangle", gain: 0.05, delay: i * 0.12 });
    });
  },
};

/* ============================================================
   Init
   ============================================================ */

function init() {
  $("#createName").value = store.name || "";
  $("#joinName").value = store.name || "";
  if (store.prefs) {
    const cardInput = $(`#cardsSegmented input[value="${store.prefs.cards}"]`);
    if (cardInput) cardInput.checked = true;
    if (store.prefs.speed) $("#createSpeed").value = String(store.prefs.speed);
  }

  syncSoundButton();
  buildUrnBalls();
  initBoard();
  wireHome();
  wireLobby();
  wireGame();
  wireOverlays();
  renderRecent();
  handleUrlRoom();
  render();

  document.addEventListener("pointerdown", () => audio.ensure(), { once: true });
  window.addEventListener("online", () => {
    if (app.role === "host" && app.room && app.connStatus !== "online") startHosting(app.room);
  });
}

function wireHome() {
  $("#createForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const name = cleanName($("#createName").value);
    if (!name) {
      $("#createName").focus();
      return;
    }
    const cards = Number($("#cardsSegmented input:checked")?.value || 2);
    const speed = Number($("#createSpeed").value || 3);
    store.name = name;
    store.prefs = { cards, speed };
    saveStore(store);
    createAndHostRoom({ name, cardsPerPlayer: cards, drawInterval: speed });
  });

  $("#joinForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = normalizeCode($("#joinCode").value);
    const name = cleanName($("#joinName").value) || store.name;
    if (!name) {
      $("#joinName").focus();
      return;
    }
    if (code.length < 4) {
      toast("Escribe el código de la sala.");
      $("#joinCode").focus();
      return;
    }
    store.name = name;
    saveStore(store);
    joinRoomByCode(code, name);
  });
}

function wireLobby() {
  $("#lobbyCardsSeg").addEventListener("change", (event) => {
    if (event.target.matches("input")) hostSetCardsPerPlayer(Number(event.target.value));
  });
  $("#lobbySpeed").addEventListener("change", (event) => hostSetDrawInterval(Number(event.target.value)));
  $("#startBtn").addEventListener("click", hostStartRound);
  $("#leaveLobby").addEventListener("click", leaveRoom);
  $("#copyInvite").addEventListener("click", copyInvite);
}

function wireGame() {
  $("#pauseBtn").addEventListener("click", hostTogglePause);
  $("#stopBtn").addEventListener("click", hostStopRound);
  $("#leaveGame").addEventListener("click", leaveRoom);
}

function wireOverlays() {
  $("#reconnectLeave").addEventListener("click", () => {
    app.net?.stop();
    app.net = null;
    app.room = null;
    app.role = null;
    app.code = "";
    hideConnOverlay();
    clearRoomUrl();
    render();
  });
}

/* ============================================================
   Screens & generic rendering
   ============================================================ */

function showScreen(name) {
  if (currentScreen !== name) window.scrollTo({ top: 0 });
  currentScreen = name;
  for (const screen of SCREENS) {
    $(`#screen-${screen}`).classList.toggle("is-active", screen === name);
  }
}

function render() {
  const room = app.room;
  document.title = room ? `#${room.code} · BingoFriends` : "BingoFriends · Bingo en vivo entre amigos";
  if (!room) {
    showScreen("home");
    renderRecent();
    return;
  }
  if (room.phase !== "ended") hideWinOverlay();
  if (room.phase === "lobby") {
    showScreen("lobby");
    renderLobby();
  } else {
    showScreen("game");
    renderGame();
  }
}

function renderRecent() {
  const section = $("#recentSection");
  const list = $("#recentList");
  const items = store.recent ?? [];
  section.hidden = items.length === 0;
  list.replaceChildren(
    ...items.map((item) =>
      el(
        "li",
        {},
        el(
          "button",
          { class: "recent-item", type: "button", onclick: () => resumeRecent(item) },
          el("span", { class: "recent-code" }, `#${item.code}`),
          el("span", { class: "recent-meta" }, `${item.role === "host" ? "Anfitrión" : "Invitado"} · ${timeAgo(item.at)}`),
          el("span", { class: "recent-go" }, item.role === "host" && store.hostRoom?.code === item.code ? "Reanudar →" : "Entrar →"),
        ),
      ),
    ),
  );
}

function resumeRecent(item) {
  if (item.role === "host" && store.hostRoom?.code === item.code) {
    restoreHostRoom(store.hostRoom);
    return;
  }
  $("#joinCode").value = item.code;
  $("#joinName").value = store.name || "";
  $("#joinName").focus();
  toast(`Código #${item.code} listo. Escribe tu nombre y entra.`);
}

function addRecent(code, role) {
  store.recent = [
    { code, role, at: Date.now() },
    ...(store.recent ?? []).filter((item) => item.code !== code),
  ].slice(0, 6);
  saveStore(store);
  renderRecent();
}

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("is-visible"), 3200);
}

/* ============================================================
   URL helpers
   ============================================================ */

function inviteUrl(code) {
  const url = new URL(location.href);
  url.hash = "";
  url.search = "";
  url.searchParams.set("sala", code);
  return url.toString();
}

function setRoomUrl(code) {
  const url = new URL(location.href);
  url.searchParams.set("sala", code);
  history.replaceState(null, "", url);
}

function clearRoomUrl() {
  const url = new URL(location.href);
  url.searchParams.delete("sala");
  history.replaceState(null, "", url);
}

function handleUrlRoom() {
  const code = normalizeCode(new URLSearchParams(location.search).get("sala"));
  if (!code) return;
  if (store.hostRoom?.code === code) {
    restoreHostRoom(store.hostRoom);
    return;
  }
  $("#joinCode").value = code;
  $("#joinName").value = store.name || "";
  $("#joinHint").textContent = `Te invitaron a la sala #${code}. Escribe tu nombre y entra.`;
  setTimeout(() => $("#joinName").focus(), 60);
}

/* ============================================================
   Connection bootstrap
   ============================================================ */

let peerJsPromise = null;

function ensurePeerJs() {
  if (window.Peer) return Promise.resolve(true);
  if (!peerJsPromise) {
    peerJsPromise = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js";
      script.onload = () => resolve(Boolean(window.Peer));
      script.onerror = () => resolve(false);
      document.head.append(script);
    });
  }
  return peerJsPromise.then((ok) => {
    if (!ok) peerJsPromise = null;
    return ok;
  });
}

async function createAndHostRoom({ name, cardsPerPlayer, drawInterval }) {
  const ok = await ensurePeerJs();
  if (!ok) {
    toast("No se pudo cargar el motor de conexión. Revisa tu internet.");
    return;
  }
  const room = {
    code: randomCode(5),
    phase: "lobby",
    settings: { cardsPerPlayer, drawInterval },
    players: [
      {
        id: store.clientId,
        name,
        cards: makeCards(cardsPerPlayer),
        connected: true,
        isHost: true,
        wins: 0,
        spectating: false,
      },
    ],
    drawn: [],
    pool: makePool(),
    lastBall: null,
    winner: null,
    paused: false,
    round: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  startHosting(room);
}

function startHosting(room) {
  app.role = "host";
  app.code = room.code;
  app.room = room;
  app.connPlayers = new Map();
  app.connStatus = "connecting";
  setRoomUrl(room.code);

  const net = new RoomHost({
    code: room.code,
    onMessage: (conn, msg) => hostHandleMessage(conn, msg),
    onLeave: (conn) => hostHandleLeave(conn),
    onStatus: (status, err) => handleHostStatus(status, err),
  });
  app.net?.stop();
  app.net = net;
  net.start();

  addRecent(room.code, "host");
  persistHostRoom();
  render();
}

function joinRoomByCode(code, name) {
  ensurePeerJs().then((ok) => {
    if (!ok) {
      toast("No se pudo cargar el motor de conexión. Revisa tu internet.");
      return;
    }
    app.role = "guest";
    app.code = code;
    app.room = null;
    app.connStatus = "connecting";
    app.lastAnimatedBall = null;
    setRoomUrl(code);
    showConnOverlay({ title: `Conectando a la sala #${code}`, text: "Buscando al anfitrión…" });

    const net = new RoomGuest({
      code,
      joinPayload: { t: "join", clientId: store.clientId, name },
      onState: (state) => {
        const first = !app.room;
        app.room = state;
        if (state.lastBall == null) app.lastAnimatedBall = null;
        if (first) addRecent(code, "guest");
        hideConnOverlay();
        render();
      },
      onMessage: (msg) => handleGuestMessage(msg),
      onStatus: (status) => handleGuestStatus(status),
      onClosed: () => {
        app.net?.stop();
        app.net = null;
        app.room = null;
        app.role = null;
        app.code = "";
        hideConnOverlay();
        clearRoomUrl();
        render();
        toast("El anfitrión cerró la sala.");
      },
    });
    app.net?.stop();
    app.net = net;
    net.start();
  });
}

/* ============================================================
   Connection status
   ============================================================ */

const CONN_LABELS = {
  idle: "Sin conectar",
  connecting: "Conectando…",
  online: "Sala en línea",
  connected: "En vivo",
  reconnecting: "Reconectando…",
  offline: "Sin conexión",
  error: "Error de conexión",
  lost: "Desconectado",
};

function renderConnBadges() {
  for (const id of ["#lobbyConn", "#gameConn"]) {
    const node = $(id);
    if (!node) continue;
    node.dataset.state = app.connStatus;
    node.querySelector(".conn-text").textContent = CONN_LABELS[app.connStatus] ?? "Conectando…";
  }
}

function handleHostStatus(status, err) {
  if (status === "id-taken") {
    if (app.role !== "host" || !app.room) return;
    hostIdRetries += 1;
    if (hostIdRetries === 1) {
      // Most likely our own stale peer id: wait a moment and retry the same code.
      app.net?.stop();
      toast("Reintentando conexión de la sala…");
      setTimeout(() => {
        if (app.role === "host" && app.room) startHosting(app.room);
      }, 1500);
      return;
    }
    if (hostIdRetries <= 4) {
      app.net?.stop();
      app.room.code = randomCode(5);
      app.code = app.room.code;
      setRoomUrl(app.code);
      persistHostRoom();
      toast("Ese código estaba ocupado, generamos otro. Comparte el link nuevo.");
      startHosting(app.room);
    }
    return;
  }

  if (status === "online") hostIdRetries = 0;
  app.connStatus = status;
  renderConnBadges();
  if (status === "offline" || status === "error") {
    toast("Hay un problema de conexión con el servidor de salas.");
    console.error("[BingoFriends] PeerJS host error:", err);
  }
}

function handleGuestStatus(status, err) {
  app.connStatus = status;
  renderConnBadges();
  if (status === "connected") {
    if (app.room) hideConnOverlay();
  } else if (status === "connecting") {
    if (!app.room) showConnOverlay({ title: `Conectando a la sala #${app.code}`, text: "Buscando al anfitrión…" });
  } else if (status === "reconnecting") {
    showConnOverlay({ title: "Reconectando…", text: "Se perdió la conexión con la sala. Intentando de nuevo." });
  } else if (status === "lost") {
    showConnOverlay({
      title: "No se pudo conectar",
      text: "Verifica el código o pide un nuevo link al anfitrión.",
      mode: "lost",
    });
  } else if (status === "error") {
    console.error("[BingoFriends] PeerJS guest error:", err);
    toast("Error de conexión. Intenta de nuevo.");
  }
}

function showConnOverlay({ title, text, mode = "loading" }) {
  const overlay = $("#reconnectOverlay");
  overlay.hidden = false;
  overlay.dataset.mode = mode;
  $("#reconnectTitle").textContent = title;
  $("#reconnectText").textContent = text;
  $("#reconnectLeave").textContent = mode === "lost" ? "Volver al inicio" : "Salir";
}

function hideConnOverlay() {
  $("#reconnectOverlay").hidden = true;
}

/* ============================================================
   Host: room authority
   ============================================================ */

function publicState(room) {
  const { pool, ...rest } = room;
  return { ...rest, remaining: pool?.length ?? 0 };
}

function broadcastState() {
  if (app.role !== "host" || !app.net) return;
  app.net.broadcast({ t: "state", state: publicState(app.room) });
}

function persistHostRoom() {
  if (app.role !== "host" || !app.room) return;
  store.hostRoom = app.room;
  saveStore(store);
}

function hostHandleMessage(conn, msg) {
  if (!msg || typeof msg !== "object" || msg.t !== "join") return;
  const room = app.room;
  if (!room) return;
  const clientId = String(msg.clientId || "").slice(0, 80);
  if (!clientId) return;

  app.connPlayers.set(conn.peer, clientId);
  let player = room.players.find((p) => p.id === clientId);
  if (!player) {
    player = {
      id: clientId,
      name: cleanName(msg.name) || "Jugador",
      cards: room.phase === "lobby" ? makeCards(room.settings.cardsPerPlayer) : [],
      spectating: room.phase !== "lobby",
      connected: true,
      isHost: false,
      wins: 0,
    };
    room.players.push(player);
    toast(`${player.name} se unió a la sala`);
  } else {
    player.connected = true;
    player.name = cleanName(msg.name) || player.name;
  }
  broadcastState();
  persistHostRoom();
  render();
}

function hostHandleLeave(conn) {
  const clientId = app.connPlayers.get(conn.peer);
  app.connPlayers.delete(conn.peer);
  const room = app.room;
  if (!room || !clientId) return;
  // A reconnect may already be live on another connection: don't mark offline.
  const stillConnected = [...app.connPlayers.values()].includes(clientId);
  const player = room.players.find((p) => p.id === clientId);
  if (player && player.connected && !stillConnected) {
    player.connected = false;
    broadcastState();
    persistHostRoom();
    render();
  }
}

function hostRemovePlayer(id) {
  const room = app.room;
  if (!room || app.role !== "host") return;
  const player = room.players.find((p) => p.id === id);
  if (!player || player.isHost) return;
  room.players = room.players.filter((p) => p.id !== id);
  for (const [peerId, clientId] of [...app.connPlayers]) {
    if (clientId !== id) continue;
    const conn = app.net?.conns.get(peerId);
    try {
      conn?.send({ t: "kicked" });
      conn?.close();
    } catch {
      /* ignore */
    }
    app.connPlayers.delete(peerId);
  }
  broadcastState();
  persistHostRoom();
  render();
  toast(`${player.name} salió de la sala`);
}

function handleGuestMessage(msg) {
  if (msg?.t === "kicked") {
    toast("Te quitaron de la sala.");
    app.net?.stop();
    app.net = null;
    app.room = null;
    app.role = null;
    app.code = "";
    hideConnOverlay();
    clearRoomUrl();
    render();
  }
}

function hostSetCardsPerPlayer(count) {
  const room = app.room;
  if (!room || app.role !== "host") return;
  room.settings.cardsPerPlayer = count;
  if (room.phase === "lobby") {
    for (const player of room.players) player.cards = makeCards(count);
  }
  syncSettingsControls();
  broadcastState();
  persistHostRoom();
  render();
}

function hostSetDrawInterval(seconds) {
  const room = app.room;
  if (!room || app.role !== "host") return;
  room.settings.drawInterval = seconds;
  if (room.phase === "playing" && !room.paused) scheduleDraw();
  broadcastState();
  persistHostRoom();
  render();
}

function hostStartRound() {
  const room = app.room;
  if (!room || app.role !== "host") return;
  room.players = room.players.filter((p) => p.connected || p.isHost);
  room.phase = "playing";
  room.pool = makePool();
  room.drawn = [];
  room.lastBall = null;
  room.winner = null;
  room.paused = false;
  room.round = (room.round || 1) + 1;
  room.updatedAt = Date.now();
  for (const player of room.players) {
    player.cards = makeCards(room.settings.cardsPerPlayer);
    player.spectating = false;
  }
  app.lastAnimatedBall = null;
  hideWinOverlay();
  broadcastState();
  persistHostRoom();
  render();
  scheduleDraw();
}

function hostTogglePause() {
  const room = app.room;
  if (!room || app.role !== "host" || room.phase !== "playing") return;
  room.paused = !room.paused;
  if (room.paused) clearDrawTimer();
  else scheduleDraw();
  broadcastState();
  persistHostRoom();
  render();
}

function hostStopRound() {
  const room = app.room;
  if (!room || app.role !== "host" || room.phase !== "playing") return;
  room.phase = "ended";
  room.winner = null;
  clearDrawTimer();
  broadcastState();
  persistHostRoom();
  render();
}

function hostBackToLobby() {
  const room = app.room;
  if (!room || app.role !== "host") return;
  room.phase = "lobby";
  room.winner = null;
  room.drawn = [];
  room.lastBall = null;
  room.paused = false;
  clearDrawTimer();
  hideWinOverlay();
  broadcastState();
  persistHostRoom();
  render();
}

function scheduleDraw() {
  clearDrawTimer();
  const room = app.room;
  if (!room || app.role !== "host" || room.phase !== "playing" || room.paused) return;
  app.drawTimer = setTimeout(() => {
    app.drawTimer = null;
    drawNextBall();
  }, room.settings.drawInterval * 1000);
}

function clearDrawTimer() {
  if (app.drawTimer) {
    clearTimeout(app.drawTimer);
    app.drawTimer = null;
  }
}

function drawNextBall() {
  const room = app.room;
  if (!room || app.role !== "host" || room.phase !== "playing" || room.paused) return;

  if (!room.pool.length) {
    hostStopRound();
    return;
  }

  const ball = room.pool.pop();
  room.drawn.push(ball);
  room.lastBall = ball;
  room.updatedAt = Date.now();

  // Random check order so simultaneous completions are not biased to the host.
  const found = findWinner(shuffle(room.players), room.drawn);
  if (found) {
    const winner = room.players.find((p) => p.id === found.playerId);
    if (winner) {
      winner.wins = (winner.wins || 0) + 1;
      room.winner = { playerId: winner.id, name: winner.name, cardIndex: found.cardIndex };
    }
    room.phase = "ended";
    clearDrawTimer();
  }

  broadcastState();
  persistHostRoom();
  render();
  if (room.phase === "playing") scheduleDraw();
}

/* ============================================================
   Leaving / restoring
   ============================================================ */

function leaveRoom() {
  clearDrawTimer();
  if (app.role === "host") {
    const net = app.net;
    net?.broadcast({ t: "closed" });
    setTimeout(() => net?.stop(), 250);
    app.net = null;
    store.hostRoom = null;
    store.recent = (store.recent ?? []).filter((item) => item.code !== app.code);
    saveStore(store);
  } else {
    app.net?.stop();
    app.net = null;
  }
  app.room = null;
  app.role = null;
  app.code = "";
  app.lastAnimatedBall = null;
  app.winShownFor = null;
  hideConnOverlay();
  hideWinOverlay();
  clearRoomUrl();
  render();
}

function restoreHostRoom(room) {
  if (!room || !Array.isArray(room.players) || !Array.isArray(room.pool)) {
    store.hostRoom = null;
    saveStore(store);
    return;
  }
  const hostPlayer = room.players.find((p) => p.isHost);
  if (hostPlayer && hostPlayer.id !== store.clientId) hostPlayer.id = store.clientId;
  for (const player of room.players) player.connected = player.id === store.clientId;
  app.lastAnimatedBall = null;
  app.winShownFor = null;
  startHosting(room);
  if (room.phase === "playing" && !room.paused) scheduleDraw();
  toast("Sala reanudada. Tus amigos pueden reconectarse.");
}

/* ============================================================
   Lobby rendering
   ============================================================ */

function renderLobby() {
  const room = app.room;
  $("#lobbyCode").textContent = room.code;
  $("#inviteUrl").value = inviteUrl(room.code);
  $("#shareWhatsapp").href = `https://wa.me/?text=${encodeURIComponent(`¡Juguemos bingo! Entra a mi sala: ${inviteUrl(room.code)}`)}`;
  renderPlayerList($("#lobbyPlayers"));
  $("#lobbyPlayerCount").textContent = String(room.players.filter((p) => p.connected).length);
  renderLobbySettings();
  renderMyCards($("#lobbyCards"));
  $("#lobbyHint").textContent =
    room.players.length <= 1
      ? "Comparte el link para que tus amigos se unan."
      : "Todos listos: el anfitrión puede iniciar la partida.";
  renderConnBadges();
}

function renderLobbySettings() {
  const isHost = app.role === "host";
  $("#hostSettings").hidden = !isHost;
  $("#guestSettings").hidden = isHost;
  $("#startBtn").hidden = !isHost;
  $("#leaveLobby").textContent = isHost ? "Cerrar sala" : "Salir de la sala";
  if (isHost) {
    syncSettingsControls();
  } else {
    $("#guestCards").textContent = String(app.room.settings.cardsPerPlayer);
    $("#guestSpeed").textContent = `${app.room.settings.drawInterval} s`;
  }
}

function syncSettingsControls() {
  const room = app.room;
  if (!room) return;
  for (const input of $$("#lobbyCardsSeg input")) {
    input.checked = Number(input.value) === room.settings.cardsPerPlayer;
  }
  $("#lobbySpeed").value = String(room.settings.drawInterval);
}

async function copyInvite() {
  const text = inviteUrl(app.room.code);
  try {
    await navigator.clipboard.writeText(text);
    toast("Link copiado. ¡Pásalo a tus amigos!");
  } catch {
    $("#inviteUrl").select();
    toast("Copia el link manualmente (Ctrl+C).");
  }
}

/* ============================================================
   Game rendering
   ============================================================ */

function renderGame() {
  const room = app.room;
  $("#gameCode").textContent = room.code;
  const connected = room.players.filter((p) => p.connected).length;
  $("#gamePlayersPill").textContent = `${connected} en línea`;
  renderPlayerList($("#gamePlayers"), { compact: true });
  renderMyCards($("#gameCards"), { game: true });
  renderHistory();
  renderBoard();

  const remaining = room.pool ? room.pool.length : room.remaining ?? 0;
  $("#ballsLeftPill").textContent = `${remaining} restantes`;

  $("#pauseBtn").textContent = room.paused ? "Reanudar" : "Pausar";
  $("#hostControls").hidden = app.role !== "host";
  $("#guestWaitHint").hidden = app.role === "host";

  const status = $("#drawStatus");
  if (room.phase === "ended") {
    status.textContent = room.winner ? `¡Bingo de ${room.winner.name}!` : "Partida terminada.";
  } else if (room.paused) {
    status.textContent = "Sorteo en pausa.";
  } else if (room.lastBall != null) {
    status.textContent = `Salió el ${room.lastBall}`;
  } else {
    status.textContent = "Preparando el sorteo…";
  }

  const current = $("#currentBall");
  if (room.lastBall != null && room.lastBall !== app.lastAnimatedBall) {
    animateBall(room.lastBall);
  } else if (room.lastBall != null) {
    setBallFace(current, room.lastBall);
  } else {
    current.textContent = "--";
    current.dataset.group = "0";
  }

  renderConnBadges();
  updateWinOverlay();
}

function renderPlayerList(list, { compact = false } = {}) {
  const room = app.room;
  if (!room) return;
  const sorted = [...room.players].sort(
    (a, b) =>
      Number(b.isHost) - Number(a.isHost) ||
      Number(b.connected) - Number(a.connected) ||
      a.name.localeCompare(b.name),
  );
  list.replaceChildren(
    ...sorted.map((player, index) =>
      el(
        "li",
        { class: `player${player.connected ? "" : " is-offline"}` },
        el("span", { class: "avatar", dataset: { group: String(index % 9) } }, player.name.charAt(0).toUpperCase()),
        el(
          "span",
          { class: "player-main" },
          el(
            "span",
            { class: "player-name" },
            player.name,
            player.id === store.clientId ? el("span", { class: "tag" }, "Tú") : null,
            player.isHost ? el("span", { class: "tag tag-host" }, "Anfitrión") : null,
            player.spectating ? el("span", { class: "tag" }, "Mirando") : null,
          ),
          el(
            "span",
            { class: "player-sub" },
            `${player.cards.length} ${player.cards.length === 1 ? "cartilla" : "cartillas"}` +
              (player.wins ? ` · ${player.wins} 🏆` : "") +
              (player.connected ? "" : " · Desconectado"),
          ),
        ),
        !compact && app.role === "host" && !player.isHost
          ? el(
              "button",
              {
                class: "icon-btn player-remove",
                type: "button",
                "aria-label": `Quitar a ${player.name}`,
                onclick: () => hostRemovePlayer(player.id),
              },
              "✕",
            )
          : null,
        el("span", { class: `status-dot${player.connected ? " is-online" : ""}`, "aria-hidden": "true" }),
      ),
    ),
  );
}

function renderMyCards(container, { game = false } = {}) {
  const room = app.room;
  const me = room?.players.find((p) => p.id === store.clientId);
  container.replaceChildren();
  if (!me || !me.cards.length) {
    container.append(
      el(
        "p",
        { class: "hint" },
        game && room.phase !== "lobby"
          ? "Estás mirando esta ronda. Jugarás en la siguiente."
          : "Entra a la sala para recibir tus cartillas.",
      ),
    );
    return;
  }
  const drawnSet = new Set(room.drawn);
  me.cards.forEach((card, index) => {
    container.append(
      cardNode(card, drawnSet, {
        label: `Cartilla ${index + 1}`,
        complete: card.every((n) => drawnSet.has(n)),
        newest: room.lastBall,
      }),
    );
  });
}

function cardNode(card, drawnSet, { label = "", complete = false, newest = null } = {}) {
  const wrapper = el("article", { class: `card${complete ? " is-complete" : ""}` });
  if (label) {
    wrapper.append(
      el(
        "header",
        { class: "card-head" },
        el("span", { class: "card-label" }, label),
        complete ? el("span", { class: "card-badge" }, "¡Completa!") : null,
      ),
    );
  }
  const grid = el("div", { class: "card-grid" });
  for (const number of card) {
    const marked = drawnSet.has(number);
    grid.append(
      el(
        "span",
        {
          class: `cell${marked ? " is-marked" : ""}${number === newest && marked ? " is-new" : ""}`,
        },
        String(number),
      ),
    );
  }
  wrapper.append(grid);
  return wrapper;
}

function renderHistory() {
  const room = app.room;
  const drawn = room?.drawn ?? [];
  const strip = $("#historyStrip");
  const last = drawn.slice(-10).reverse();
  strip.replaceChildren(
    ...(last.length
      ? last.map((n) =>
          el(
            "span",
            {
              class: `ball ball-sm${n === room.lastBall ? " is-new" : ""}`,
              dataset: { group: String(ballGroup(n)) },
            },
            String(n),
          ),
        )
      : [el("span", { class: "hint" }, "Aún no sale ninguna bolita.")]),
  );
}

function initBoard() {
  const board = $("#fullBoard");
  for (let n = 1; n <= 90; n += 1) {
    const cell = el("span", { class: "board-cell", dataset: { group: String(ballGroup(n)) } }, String(n));
    app.boardCells.set(n, cell);
    board.append(cell);
  }
}

function renderBoard() {
  const drawn = new Set(app.room?.drawn ?? []);
  for (const [n, cell] of app.boardCells) cell.classList.toggle("is-drawn", drawn.has(n));
  const summary = $("#boardDetails summary");
  if (summary) summary.textContent = `Ver tablero completo (${drawn.size} de 90)`;
}

/* ============================================================
   Ball animation
   ============================================================ */

function setBallFace(node, number) {
  node.textContent = String(number);
  node.dataset.group = String(ballGroup(number));
}

function animateBall(number) {
  app.lastAnimatedBall = number;
  const current = $("#currentBall");
  const urn = $("#urn");

  if (!app.reducedMotion) {
    urn.classList.remove("is-shaking");
    void urn.offsetWidth;
    urn.classList.add("is-shaking");
    setTimeout(() => urn.classList.remove("is-shaking"), 650);
    flyBall(number, current);
  }

  const delay = app.reducedMotion ? 0 : 470;
  setTimeout(() => {
    setBallFace(current, number);
    current.classList.remove("is-pop");
    void current.offsetWidth;
    current.classList.add("is-pop");
  }, delay);

  audio.ball();
}

function flyBall(number, target) {
  const urn = $("#urn");
  const urnRect = urn.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  if (!urnRect.width || !targetRect.width) return;

  const fly = el("span", { class: "fly-ball", dataset: { group: String(ballGroup(number)) } }, String(number));
  const startX = urnRect.left + urnRect.width / 2;
  const startY = urnRect.top + urnRect.height * 0.3;
  fly.style.left = `${startX}px`;
  fly.style.top = `${startY}px`;
  fly.style.setProperty("--dx", `${targetRect.left + targetRect.width / 2 - startX}px`);
  fly.style.setProperty("--dy", `${targetRect.top + targetRect.height / 2 - startY}px`);
  document.body.append(fly);
  fly.addEventListener("animationend", () => fly.remove(), { once: true });
}

function buildUrnBalls() {
  const globe = $(".urn-globe");
  if (!globe) return;
  for (let i = 0; i < 16; i += 1) {
    const ball = el("span", { class: "urn-ball", dataset: { group: String(i % 9) } });
    ball.style.setProperty("--bx", `${8 + Math.random() * 70}%`);
    ball.style.setProperty("--by", `${28 + Math.random() * 58}%`);
    ball.style.setProperty("--size", `${10 + Math.random() * 9}px`);
    ball.style.setProperty("--dur", `${1.6 + Math.random() * 2.2}s`);
    ball.style.setProperty("--delay", `${-Math.random() * 3}s`);
    ball.style.setProperty("--dx", `${(Math.random() * 12 - 6).toFixed(1)}px`);
    globe.append(ball);
  }
}

/* ============================================================
   Win overlay & confetti
   ============================================================ */

function updateWinOverlay() {
  const room = app.room;
  const overlay = $("#winOverlay");
  if (!room || room.phase !== "ended") {
    overlay.hidden = true;
    app.winShownFor = null;
    return;
  }
  const key = `${room.round}:${room.winner?.playerId ?? "none"}:${room.winner?.cardIndex ?? -1}`;
  if (app.winShownFor === key) return;
  app.winShownFor = key;

  overlay.hidden = false;
  const winner = room.winner;
  const mine = Boolean(winner && winner.playerId === store.clientId);
  $("#winEyebrow").textContent = winner ? "¡Bingo!" : "Partida terminada";
  $("#winTitle").textContent = winner
    ? mine
      ? `¡Ganaste, ${winner.name}!`
      : `¡Ganó ${winner.name}!`
    : "Nadie cantó bingo esta vez.";

  const preview = $("#winCardPreview");
  preview.replaceChildren();
  if (winner) {
    const player = room.players.find((p) => p.id === winner.playerId);
    const card = player?.cards?.[winner.cardIndex];
    if (card) {
      preview.append(cardNode(card, new Set(room.drawn), { label: `Cartilla ganadora · ${winner.name}`, complete: true }));
    }
  }

  const actions = $("#winActions");
  actions.replaceChildren();
  if (app.role === "host") {
    actions.append(
      el("button", { class: "btn btn-primary", type: "button", onclick: hostStartRound }, "Nueva ronda"),
      el("button", { class: "btn btn-ghost", type: "button", onclick: hostBackToLobby }, "Volver al lobby"),
    );
  } else {
    actions.append(
      el("p", { class: "hint" }, "Esperando al anfitrión…"),
      el("button", { class: "btn btn-ghost", type: "button", onclick: leaveRoom }, "Salir de la sala"),
    );
  }

  if (winner) {
    launchConfetti();
    audio.win();
  }
}

function hideWinOverlay() {
  $("#winOverlay").hidden = true;
  app.winShownFor = null;
}

function launchConfetti() {
  if (app.reducedMotion) return;
  const layer = $("#confetti");
  const colors = ["#ffd23f", "#4dd8ff", "#ff6b8b", "#4fe0a8", "#b07cff", "#ff9f5a"];
  for (let i = 0; i < 28; i += 1) {
    const piece = el("span", { class: "confetti-piece" });
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = colors[i % colors.length];
    piece.style.setProperty("--dur", `${2.2 + Math.random() * 1.8}s`);
    piece.style.setProperty("--delay", `${Math.random() * 0.5}s`);
    piece.style.transform = `rotate(${Math.random() * 360}deg)`;
    layer.append(piece);
    setTimeout(() => piece.remove(), 5200);
  }
}

/* ============================================================
   Sound toggle
   ============================================================ */

function syncSoundButton() {
  const button = $("#soundBtn");
  button.textContent = store.sound ? "🔊" : "🔇";
  button.setAttribute("aria-pressed", String(store.sound));
  button.setAttribute("aria-label", store.sound ? "Sonido activado" : "Sonido desactivado");
}

$("#soundBtn").addEventListener("click", () => {
  store.sound = !store.sound;
  saveStore(store);
  syncSoundButton();
  if (store.sound) audio.ball();
});

init();
