// Load the WebSocket server URL from the deployment's config, if it provides one.
// webrtc.js waits for this promise and falls back to a default URL, so it must never reject.
window.penteConfigReady = (async () => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch('/api/config', { signal: controller.signal });
    if (response.ok) {
      const { wsServerUrl } = await response.json();
      if (typeof wsServerUrl === 'string' && /^wss?:\/\//.test(wsServerUrl)) {
        window.WS_SERVER_URL = wsServerUrl;
      }
    }
  } catch (error) {
    // No config endpoint (e.g. local development): use the default URL
  } finally {
    clearTimeout(timeout);
  }
})();

const ROOM_ID_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes (I, L, O, 0, 1)
const ROOM_ID_LENGTH = 6;
const { ROOM_ID_PATTERN } = PenteInvite;

const createBtn = document.getElementById('createRoom');
const joinForm = document.getElementById('joinForm');
const joinBtn = document.getElementById('joinRoom');
const disconnectBtn = document.getElementById('disconnect');
const roomIdInput = document.getElementById('roomId');
const roomIdError = document.getElementById('roomIdError');
const roomIdDisplay = document.getElementById('roomIdDisplay');
const roomIdValue = document.getElementById('roomIdValue');
const copyStatus = document.getElementById('copyStatus');
const shareInviteBtn = document.getElementById('shareInvite');
const inviteLink = document.getElementById('inviteLink');
const inviteNotice = document.getElementById('inviteNotice');
const newGameButton = document.getElementById('newGameButton');
const placeBar = document.getElementById('placeBar');
const placeButton = document.getElementById('placeStone');
const messageEl = document.getElementById('message');

const game = new PenteGame();
const webrtc = new WebRTCManager();

// 'idle' (no session), 'connecting' (attempt in progress) or 'connected' (playing)
let phase = 'idle';
// The last state reported by webrtc.onStatusChange
let connectionState = 'disconnected';
// True after the user clicks Disconnect, so the resulting events aren't shown as errors
let disconnectRequested = false;

function generateRoomId() {
  // Reject values that would make some characters more likely than others
  const limit = 256 - (256 % ROOM_ID_ALPHABET.length);
  let id = '';
  while (id.length < ROOM_ID_LENGTH) {
    const [value] = crypto.getRandomValues(new Uint8Array(1));
    if (value < limit) {
      id += ROOM_ID_ALPHABET[value % ROOM_ID_ALPHABET.length];
    }
  }
  return id;
}

function setPhase(newPhase) {
  phase = newPhase;
  createBtn.disabled = phase !== 'idle';
  joinBtn.disabled = phase !== 'idle';
  // Also available while connecting, to cancel the attempt
  disconnectBtn.disabled = phase === 'idle';
  if (phase === 'idle') {
    roomIdDisplay.hidden = true;
  }
  render(game.getGameState());
}

function setRoomIdError(text) {
  roomIdError.textContent = text;
  if (text) {
    roomIdInput.setAttribute('aria-invalid', 'true');
  } else {
    roomIdInput.removeAttribute('aria-invalid');
  }
}

function beginAttempt() {
  disconnectRequested = false;
  connectionState = 'connecting';
  setRoomIdError('');
  inviteNotice.textContent = '';
  hideMessage();
  setPhase('connecting');
}

// Connection controls
createBtn.addEventListener('click', () => {
  if (phase !== 'idle') {
    return;
  }
  const roomId = generateRoomId();
  beginAttempt();
  roomIdValue.textContent = roomId;
  copyStatus.textContent = '';
  inviteLink.hidden = true;
  roomIdDisplay.hidden = false;
  // The clicked button is now disabled, so give keyboard focus somewhere useful
  document.getElementById('copyRoomId').focus();
  webrtc.createRoom(roomId);
});

joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (phase !== 'idle') {
    return;
  }
  const roomId = roomIdInput.value.trim().toUpperCase();
  roomIdInput.value = roomId;
  if (!ROOM_ID_PATTERN.test(roomId)) {
    setRoomIdError(
      roomId
        ? 'Room IDs are 4 to 12 letters and numbers. Please check the code.'
        : 'Please enter a room ID'
    );
    roomIdInput.focus();
    return;
  }
  if (document.activeElement === joinBtn) {
    roomIdInput.focus();
  }
  beginAttempt();
  webrtc.joinRoom(roomId);
});

roomIdInput.addEventListener('input', () => {
  setRoomIdError('');
  // The notice names the invited room, which is no longer what the field says
  inviteNotice.textContent = '';
});

disconnectBtn.addEventListener('click', () => {
  disconnectRequested = true;
  webrtc.disconnect();
  endSession();
  showMessage('Disconnected', 'info');
  createBtn.focus();
});

document.getElementById('copyRoomId').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(roomIdValue.textContent);
    copyStatus.textContent = 'Copied!';
  } catch (error) {
    // Clipboard blocked or unavailable: select the code so it can be copied by hand
    window.getSelection().selectAllChildren(roomIdValue);
    copyStatus.textContent = "Couldn't copy automatically. The code is selected: copy it manually.";
  }
});

function getInviteUrl() {
  return PenteInvite.buildInviteUrl(window.location.href, roomIdValue.textContent);
}

// For when the link can't be handed over automatically: show it, selected
function showInviteLink(url, status) {
  inviteLink.value = url;
  inviteLink.hidden = false;
  inviteLink.focus();
  inviteLink.select();
  copyStatus.textContent = status;
}

document.getElementById('copyInvite').addEventListener('click', async () => {
  const url = getInviteUrl();
  try {
    await navigator.clipboard.writeText(url);
    inviteLink.hidden = true;
    copyStatus.textContent = 'Invite link copied!';
  } catch (error) {
    showInviteLink(url, "Couldn't copy automatically. The link is selected: copy it manually.");
  }
});

shareInviteBtn.hidden = typeof navigator.share !== 'function';
shareInviteBtn.addEventListener('click', async () => {
  const url = getInviteUrl();
  copyStatus.textContent = '';
  try {
    await navigator.share({ title: 'Pente', text: 'Play Pente with me', url });
  } catch (error) {
    // AbortError means the user closed the share sheet
    if (error.name !== 'AbortError') {
      showInviteLink(url, "Couldn't open sharing. The link is selected: copy it manually.");
    }
  }
});

// Opened from an invite link: fill in the code, but leave joining to the visitor, as it
// reveals both players' IP addresses to each other.
function readInvite() {
  const url = window.location.href;
  if (!PenteInvite.hasRoomParam(url)) {
    return;
  }
  // Keep the code out of refreshes, bookmarks and screenshots
  try {
    history.replaceState(history.state, '', PenteInvite.removeRoomParam(url));
  } catch (error) {
    // Not allowed here (e.g. file://): the code just stays in the address bar
  }
  const roomId = PenteInvite.readRoomId(url);
  if (roomId) {
    roomIdInput.value = roomId;
    inviteNotice.textContent = `You have been invited to room ${roomId}. Press Join Room to play.`;
    joinBtn.focus();
  } else {
    roomIdInput.value = '';
    setRoomIdError('That invite link is not valid. Ask your friend for the room code.');
  }
}

readInvite();

function endSession() {
  roomIdInput.value = '';
  game.setMyPlayerNumber(null);
  setPhase('idle');
}

// WebRTC event handlers
webrtc.onStatusChange = (status, state) => {
  connectionState = state;
  const statusEl = document.getElementById('connectionStatus');
  setText(statusEl, status);
  statusEl.className = `status ${state}`;
  // A failed attempt ends here. An established session only ends when
  // onConnectionChange says so, as signaling can drop while the game goes on.
  if (phase === 'connecting' && (state === 'error' || state === 'disconnected')) {
    setPhase('idle');
  }
};

webrtc.onError = (error) => {
  if (disconnectRequested) {
    return;
  }
  showMessage(error, 'error');
  if (phase === 'connecting') {
    setPhase('idle');
  }
};

// May be called repeatedly, and with false while still connecting: only act on real changes
webrtc.onConnectionChange = (connected) => {
  if (connected) {
    if (phase === 'connected' || disconnectRequested || !webrtc.isConnected()) {
      return;
    }
    hideMessage();
    game.startSession(webrtc.getMyPlayerNumber());
    setPhase('connected');
  } else if (phase === 'connected') {
    endSession();
    if (!disconnectRequested && !messageEl.classList.contains('error')) {
      showMessage('The connection to your opponent was lost. Create or join a room to play again.', 'info');
    }
  } else if (phase === 'connecting' && connectionState !== 'connecting') {
    setPhase('idle');
  }
};

// Messages come from the other player's browser and must not be trusted: only their own
// legal moves and a new game after a finished one are accepted. Scores and results are
// always worked out locally.
webrtc.onMessage = (message) => {
  if (phase !== 'connected' || !message) {
    return;
  }
  if (message.type === 'move') {
    game.applyRemoteMove(message.row, message.col, message.player);
  } else if (message.type === 'reset') {
    const buttonHadFocus = document.activeElement === newGameButton;
    if (game.applyRemoteReset(message.gameNumber)) {
      showMessage('Your opponent started a new game', 'info');
      if (buttonHadFocus) {
        game.focusBoard();
      }
    }
  }
};

// Game event handlers
game.onMove = (row, col, player, capturedPairs) => {
  const isMine = player === game.myPlayerNumber;
  if (isMine) {
    webrtc.sendMessage({ type: 'move', row, col, player });
  }

  const pairs = `${capturedPairs} ${capturedPairs === 1 ? 'pair' : 'pairs'}`;
  if (!isMine) {
    announce(
      `Opponent placed a stone at row ${row + 1}, column ${col + 1}` +
        (capturedPairs ? ` and captured ${pairs}` : '')
    );
  } else if (capturedPairs) {
    announce(`You captured ${pairs}`);
  }
};

game.onGameOver = (winner, reason) => {
  const text = {
    'five-in-row': `Player ${winner} wins with 5 in a row!`,
    captures: `Player ${winner} wins by capturing 5 pairs!`,
    draw: 'Draw! The board is full.',
  }[reason];
  showMessage(text, reason === 'draw' ? 'info' : 'winner');
};

game.onUpdate = render;

// Touch screens: a tap aims, this button plays the stone. The bar appears with the
// first aim and then stays, so the page doesn't jump on every move.
game.onAimChange = (aim) => {
  if (aim) {
    placeBar.hidden = false;
    announce(`Aiming at row ${aim.row + 1}, column ${aim.col + 1}. Press Place stone to confirm.`);
  }
  updatePlaceButton(game.getGameState());
};

function updatePlaceButton(gameState) {
  const myTurn = phase === 'connected' && !gameState.gameOver &&
    gameState.currentPlayer === gameState.myPlayerNumber;
  placeButton.disabled = !game.aim;
  if (game.aim) {
    placeButton.textContent = 'Place stone';
  } else {
    placeButton.textContent = myTurn ? 'Tap a square to aim' : 'Wait for your turn';
  }
}

placeButton.addEventListener('click', () => {
  game.confirmAim();
});

game.onRejectedClick = (reason) => {
  announce(
    {
      'not-connected': 'Create or join a room to start',
      'game-over': 'The game is over',
      'not-your-turn': "It is your opponent's turn",
      occupied: 'That position is already taken',
    }[reason]
  );
};

newGameButton.addEventListener('click', () => {
  if (phase !== 'connected' || !game.gameOver) {
    return;
  }
  game.startNewGame();
  webrtc.sendMessage({ type: 'reset', gameNumber: game.gameNumber });
  hideMessage();
  game.focusBoard();
});

function describeTurn(gameState) {
  if (phase === 'connecting') {
    return 'Waiting to connect to your opponent';
  }
  if (phase !== 'connected') {
    return 'Create or join a room to start';
  }
  if (gameState.gameOver) {
    if (!gameState.winner) {
      return 'Draw';
    }
    return gameState.winner === gameState.myPlayerNumber ? 'You won!' : 'Opponent won';
  }
  const color = gameState.currentPlayer === 1 ? 'Black' : 'White';
  return gameState.currentPlayer === gameState.myPlayerNumber
    ? `Your turn (${color})`
    : `Opponent's turn (${color})`;
}

function render(gameState) {
  const inPlay = phase === 'connected' && !gameState.gameOver;

  for (const player of [1, 2]) {
    const infoEl = document.getElementById(`player${player}Info`);
    const isYou = gameState.myPlayerNumber === player;
    infoEl.classList.toggle('active', inPlay && gameState.currentPlayer === player);
    infoEl.classList.toggle('you', isYou);
    infoEl.querySelector('.you-label').hidden = !isYou;
    document.getElementById(`p${player}Captures`).textContent = gameState.captures[player];
    document.getElementById(`p${player}Wins`).textContent = gameState.wins[player];
  }

  newGameButton.hidden = !(phase === 'connected' && gameState.gameOver);
  updatePlaceButton(gameState);
  setText(document.getElementById('turnStatus'), describeTurn(gameState));
}

// Avoid touching live regions when nothing changed, so they aren't announced again
function setText(element, text) {
  if (element.textContent !== text) {
    element.textContent = text;
  }
}

function announce(text) {
  const announcer = document.getElementById('moveAnnouncer');
  // A trailing non-breaking space makes a repeated message count as a change
  announcer.textContent = announcer.textContent === text ? `${text}\u00a0` : text;
}

function showMessage(text, type = 'info') {
  document.getElementById('messageText').textContent = text;
  messageEl.className = `message ${type}`;
  messageEl.hidden = false;
}

function hideMessage() {
  messageEl.hidden = true;
  messageEl.className = 'message info';
}
