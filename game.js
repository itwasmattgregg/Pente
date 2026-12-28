class PenteGame {
    constructor() {
        this.boardSize = 19;
        this.board = Array(this.boardSize).fill(null).map(() => Array(this.boardSize).fill(0));
        this.currentPlayer = 1; // 1 = black, 2 = white
        this.myPlayerNumber = null; // Which player am I? (1 or 2)
        this.captures = { 1: 0, 2: 0 };
        this.wins = { 1: 0, 2: 0 }; // Track overall wins per player
        this.gameNumber = 1; // Track which game we're on (for alternating starting player)
        this.gameOver = false;
        this.winner = null; // 1 or 2 once somebody has won
        this.callbacks = {
            onMove: null,
            onGameOver: null,
            onUpdate: null,
            onRejectedClick: null,
            onAimChange: null
        };

        // On touch screens the squares are smaller than a fingertip, so a tap only
        // aims ({ row, col }) and the move is made with confirmAim()
        this.aim = null;
        this.lastPointerType = 'mouse';

        // Rendering is optional so the rules can run (and be tested) without a DOM
        this.boardEl = typeof document !== 'undefined' ? document.getElementById('gameBoard') : null;
        this.cells = []; // cells[row][col] -> element
        this.focusPosition = { row: 9, col: 9 }; // The board's single tab stop
        this.lastMove = null; // { row, col } of the most recent stone

        this.initBoard();
    }

    setMyPlayerNumber(playerNumber) {
        this.myPlayerNumber = playerNumber;
        this.clearAim();
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }
    }

    initBoard() {
        if (!this.boardEl) {
            return;
        }

        this.boardEl.textContent = '';
        // Sizing is left to CSS to prevent layout shifts

        for (let row = 0; row < this.boardSize; row++) {
            const rowEl = document.createElement('div');
            rowEl.className = 'board-row';
            rowEl.setAttribute('role', 'row');
            this.cells[row] = [];

            for (let col = 0; col < this.boardSize; col++) {
                const cell = document.createElement('div');
                cell.className = 'cell';
                cell.dataset.row = row;
                cell.dataset.col = col;
                cell.setAttribute('role', 'gridcell');
                cell.tabIndex = -1;
                cell.addEventListener('click', (event) => {
                    // Keyboard-generated clicks have no pointer type and detail 0
                    const pointerType = event.pointerType ||
                        (event.detail === 0 ? 'keyboard' : this.lastPointerType);
                    if (pointerType === 'touch' || pointerType === 'pen') {
                        this.handleCellTap(row, col);
                    } else {
                        this.handleCellClick(row, col);
                    }
                });
                cell.addEventListener('focus', () => this.setFocusPosition(row, col));
                rowEl.appendChild(cell);
                this.cells[row][col] = cell;
                this.updateCellLabel(row, col);
            }

            this.boardEl.appendChild(rowEl);
        }

        this.setFocusPosition(this.focusPosition.row, this.focusPosition.col);
        this.boardEl.addEventListener('keydown', (event) => this.handleKeyDown(event));
        // Not every browser reports the pointer type on click events
        this.boardEl.addEventListener('pointerdown', (event) => {
            this.lastPointerType = event.pointerType || 'mouse';
        });
    }

    // Roving tabindex: exactly one cell can be reached with Tab
    setFocusPosition(row, col) {
        this.cells[this.focusPosition.row][this.focusPosition.col].tabIndex = -1;
        this.focusPosition = { row, col };
        this.cells[row][col].tabIndex = 0;
    }

    focusBoard() {
        if (this.boardEl) {
            this.cells[this.focusPosition.row][this.focusPosition.col].focus();
        }
    }

    handleKeyDown(event) {
        if (event.ctrlKey || event.altKey || event.metaKey) {
            return;
        }

        const last = this.boardSize - 1;
        let { row, col } = this.focusPosition;

        switch (event.key) {
            case 'ArrowUp':
                row = Math.max(0, row - 1);
                break;
            case 'ArrowDown':
                row = Math.min(last, row + 1);
                break;
            case 'ArrowLeft':
                col = Math.max(0, col - 1);
                break;
            case 'ArrowRight':
                col = Math.min(last, col + 1);
                break;
            case 'Home':
                col = 0;
                break;
            case 'End':
                col = last;
                break;
            case 'Enter':
            case ' ':
                event.preventDefault();
                if (!event.repeat) {
                    this.handleCellClick(row, col);
                }
                return;
            default:
                return;
        }

        event.preventDefault();
        this.cells[row][col].focus();
    }

    // Why the local player can't play here right now, or null if they can
    getClickRejection(row, col) {
        if (this.myPlayerNumber === null) {
            return 'not-connected';
        }
        if (this.gameOver) {
            return 'game-over';
        }
        if (this.currentPlayer !== this.myPlayerNumber) {
            return 'not-your-turn';
        }
        if (!this.isValidPosition(row, col) || this.board[row][col] !== 0) {
            return 'occupied';
        }
        return null;
    }

    rejectClick(rejection) {
        if (this.callbacks.onRejectedClick) {
            this.callbacks.onRejectedClick(rejection);
        }
    }

    // Mouse and keyboard: place the stone straight away
    handleCellClick(row, col) {
        const rejection = this.getClickRejection(row, col);
        if (rejection) {
            this.rejectClick(rejection);
            return false;
        }

        return this.makeMove(row, col, this.currentPlayer);
    }

    // Touch: aim at the square. Nothing is played until confirmAim().
    handleCellTap(row, col) {
        const rejection = this.getClickRejection(row, col);
        if (rejection) {
            this.rejectClick(rejection);
            return false;
        }

        this.setAim({ row, col });
        return true;
    }

    // Play the stone at the aimed square
    confirmAim() {
        if (!this.aim) {
            return false;
        }
        const { row, col } = this.aim;
        return this.handleCellClick(row, col);
    }

    clearAim() {
        this.setAim(null);
    }

    setAim(position) {
        const previous = this.aim;
        if (!previous && !position) {
            return;
        }
        this.aim = position;

        if (this.boardEl) {
            if (previous) {
                this.renderAim(previous, false);
            }
            if (position) {
                this.renderAim(position, true);
            }
        }
        if (this.callbacks.onAimChange) {
            this.callbacks.onAimChange(position ? { ...position } : null);
        }
    }

    // Show or hide the ghost stone and the highlighted row and column
    renderAim({ row, col }, visible) {
        for (let i = 0; i < this.boardSize; i++) {
            this.cells[row][i].classList.toggle('aim-line', visible);
            this.cells[i][col].classList.toggle('aim-line', visible);
        }
        const cell = this.cells[row][col];
        cell.classList.toggle('aim', visible);
        const ghost = cell.querySelector('.ghost-stone');
        if (ghost) {
            ghost.remove();
        }
        if (visible) {
            const stone = document.createElement('div');
            stone.className = `ghost-stone ${this.currentPlayer === 1 ? 'black' : 'white'}`;
            cell.appendChild(stone);
        }
    }

    // Moves can come from the other player's browser, so everything is validated here.
    // Returns false and changes nothing if the move is not legal.
    isLegalMove(row, col, player) {
        return !this.gameOver &&
            Number.isInteger(row) &&
            Number.isInteger(col) &&
            this.isValidPosition(row, col) &&
            (player === 1 || player === 2) &&
            player === this.currentPlayer &&
            this.board[row][col] === 0;
    }

    makeMove(row, col, player) {
        if (!this.isLegalMove(row, col, player)) {
            return false;
        }

        this.clearAim();

        // Place stone
        this.board[row][col] = player;
        this.renderMove(row, col, player);

        // Check for captures
        const captured = this.checkAndPerformCaptures(row, col, player);
        // Each capture is a pair of 2 stones, so divide by 2 to get the number of pairs
        const capturedPairs = captured.length / 2;
        this.captures[player] += capturedPairs;

        // Check win conditions
        let winReason = null;

        if (this.checkFiveInRow(row, col, player)) {
            winReason = 'five-in-row';
        }

        if (this.captures[player] >= 5) {
            winReason = 'captures';
        }

        const isDraw = !winReason && this.isBoardFull();

        if (winReason) {
            this.winner = player;
            this.wins[player]++;
        }
        this.gameOver = Boolean(winReason) || isDraw;

        // Switch player (even if game is over, for consistency)
        this.currentPlayer = this.currentPlayer === 1 ? 2 : 1;

        // Always notify callbacks about the move (even if it's a winning move)
        // This ensures the other player receives the move
        if (this.callbacks.onMove) {
            this.callbacks.onMove(row, col, player, capturedPairs);
        }

        // Update UI
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }

        if (this.gameOver && this.callbacks.onGameOver) {
            this.callbacks.onGameOver(winReason ? player : null, winReason || 'draw');
        }

        return true;
    }

    // Apply a move received from the other player: it may only be their own move.
    applyRemoteMove(row, col, player) {
        if (this.myPlayerNumber === null || player === this.myPlayerNumber) {
            return false;
        }
        return this.makeMove(row, col, player);
    }

    // Apply a "new game" request from the other player. Only valid once this game is
    // over and for the very next game, so a peer can't wipe a game in progress and
    // both players clicking "New Game" at the same time only starts one game.
    applyRemoteReset(gameNumber) {
        if (!this.gameOver || gameNumber !== this.gameNumber + 1) {
            return false;
        }
        this.startNewGame();
        return true;
    }

    isBoardFull() {
        return this.board.every(row => row.every(cell => cell !== 0));
    }

    checkAndPerformCaptures(row, col, player) {
        const opponent = player === 1 ? 2 : 1;
        const captured = [];
        const directions = [
            [0, 1],   // horizontal
            [1, 0],   // vertical
            [1, 1],   // diagonal /
            [1, -1]   // diagonal \
        ];

        for (const [dx, dy] of directions) {
            // Check both directions along this line
            for (const direction of [-1, 1]) {
                const checkRow = row + direction * dx;
                const checkCol = col + direction * dy;
                const nextRow = row + direction * 2 * dx;
                const nextCol = col + direction * 2 * dy;
                const farRow = row + direction * 3 * dx;
                const farCol = col + direction * 3 * dy;

                // Check if there are two opponent stones followed by our stone
                if (this.isValidPosition(checkRow, checkCol) &&
                    this.isValidPosition(nextRow, nextCol) &&
                    this.board[checkRow][checkCol] === opponent &&
                    this.board[nextRow][nextCol] === opponent) {
                    
                    // Check if the far position has our stone (capture)
                    if (this.isValidPosition(farRow, farCol) &&
                        this.board[farRow][farCol] === player) {
                        // Capture the two opponent stones
                        this.board[checkRow][checkCol] = 0;
                        this.board[nextRow][nextCol] = 0;
                        this.removeStone(checkRow, checkCol);
                        this.removeStone(nextRow, nextCol);
                        captured.push([checkRow, checkCol], [nextRow, nextCol]);
                    }
                }
            }
        }

        return captured;
    }

    checkFiveInRow(row, col, player) {
        const directions = [
            [0, 1],   // horizontal
            [1, 0],   // vertical
            [1, 1],   // diagonal /
            [1, -1]   // diagonal \
        ];

        for (const [dx, dy] of directions) {
            let count = 1; // Count the current stone

            // Check in positive direction
            for (let i = 1; i < 5; i++) {
                const newRow = row + i * dx;
                const newCol = col + i * dy;
                if (this.isValidPosition(newRow, newCol) && 
                    this.board[newRow][newCol] === player) {
                    count++;
                } else {
                    break;
                }
            }

            // Check in negative direction
            for (let i = 1; i < 5; i++) {
                const newRow = row - i * dx;
                const newCol = col - i * dy;
                if (this.isValidPosition(newRow, newCol) && 
                    this.board[newRow][newCol] === player) {
                    count++;
                } else {
                    break;
                }
            }

            if (count >= 5) {
                return true;
            }
        }

        return false;
    }

    isValidPosition(row, col) {
        return row >= 0 && row < this.boardSize && col >= 0 && col < this.boardSize;
    }

    updateCellLabel(row, col) {
        const contents = ['empty', 'black stone', 'white stone'][this.board[row][col]];
        const isLast = this.lastMove && this.lastMove.row === row && this.lastMove.col === col;
        this.cells[row][col].setAttribute(
            'aria-label',
            `Row ${row + 1}, column ${col + 1}, ${contents}${isLast ? ', last move' : ''}`
        );
    }

    // Mark the most recent stone (or none, when position is null)
    setLastMove(position) {
        const previous = this.lastMove;
        this.lastMove = position;
        if (!this.boardEl) {
            return;
        }
        for (const spot of [previous, position]) {
            if (spot) {
                this.cells[spot.row][spot.col].classList.toggle('last-move', spot === position);
                this.updateCellLabel(spot.row, spot.col);
            }
        }
    }

    renderMove(row, col, player) {
        if (this.boardEl) {
            const stone = document.createElement('div');
            stone.className = `stone ${player === 1 ? 'black' : 'white'}`;
            this.cells[row][col].appendChild(stone);
        }
        this.setLastMove({ row, col });
    }

    removeStone(row, col) {
        if (!this.boardEl) {
            return;
        }
        const stone = this.cells[row][col].querySelector('.stone');
        if (stone) {
            stone.remove();
        }
        this.updateCellLabel(row, col);
    }

    clearBoard() {
        this.board = Array(this.boardSize).fill(null).map(() => Array(this.boardSize).fill(0));
        this.setLastMove(null);
        // Reuse the existing cells so keyboard focus on the board is not lost
        for (let row = 0; row < this.cells.length; row++) {
            for (let col = 0; col < this.boardSize; col++) {
                this.removeStone(row, col);
            }
        }
    }

    reset() {
        this.clearAim();
        this.clearBoard();
        // Alternate starting player: odd games = Player 1, even games = Player 2
        this.currentPlayer = this.gameNumber % 2 === 1 ? 1 : 2;
        this.captures = { 1: 0, 2: 0 };
        this.gameOver = false;
        this.winner = null;
        // Keep myPlayerNumber and wins - don't reset them

        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }
    }

    // Start from scratch with a newly connected opponent, so both sides always agree
    startSession(playerNumber) {
        this.myPlayerNumber = playerNumber;
        this.wins = { 1: 0, 2: 0 };
        this.gameNumber = 1;
        this.reset();
    }

    startNewGame() {
        this.gameNumber++;
        this.reset();
    }

    setGameNumber(gameNumber) {
        this.gameNumber = gameNumber;
        // Update starting player based on game number
        this.currentPlayer = this.gameNumber % 2 === 1 ? 1 : 2;
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }
    }

    resetWins() {
        this.wins = { 1: 0, 2: 0 };
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }
    }

    getGameState() {
        return {
            board: this.board.map(row => [...row]),
            currentPlayer: this.currentPlayer,
            myPlayerNumber: this.myPlayerNumber,
            captures: { ...this.captures },
            wins: { ...this.wins },
            gameNumber: this.gameNumber,
            gameOver: this.gameOver,
            winner: this.winner
        };
    }

    getWins() {
        return { ...this.wins };
    }

    set onMove(callback) {
        this.callbacks.onMove = callback;
    }

    set onGameOver(callback) {
        this.callbacks.onGameOver = callback;
    }

    set onAimChange(callback) {
        this.callbacks.onAimChange = callback;
    }

    set onUpdate(callback) {
        this.callbacks.onUpdate = callback;
    }

    set onRejectedClick(callback) {
        this.callbacks.onRejectedClick = callback;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { PenteGame };
}
