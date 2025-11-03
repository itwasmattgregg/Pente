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
        this.callbacks = {
            onMove: null,
            onGameOver: null,
            onUpdate: null
        };
        
        this.initBoard();
    }

    setMyPlayerNumber(playerNumber) {
        this.myPlayerNumber = playerNumber;
        console.log(`I am Player ${playerNumber} (${playerNumber === 1 ? 'Black' : 'White'})`);
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }
    }

    initBoard() {
        const boardEl = document.getElementById('gameBoard');
        boardEl.innerHTML = '';
        // Don't set inline styles - let CSS handle the sizing to prevent layout shifts

        for (let row = 0; row < this.boardSize; row++) {
            for (let col = 0; col < this.boardSize; col++) {
                const cell = document.createElement('div');
                cell.className = 'cell';
                cell.dataset.row = row;
                cell.dataset.col = col;
                cell.addEventListener('click', () => this.handleCellClick(row, col));
                boardEl.appendChild(cell);
            }
        }
    }

    handleCellClick(row, col) {
        if (this.gameOver || this.board[row][col] !== 0) {
            return;
        }

        // Only allow moves if it's my turn and I'm assigned a player number
        if (this.myPlayerNumber === null) {
            console.log('Waiting for player assignment...');
            return;
        }

        if (this.currentPlayer !== this.myPlayerNumber) {
            console.log(`Not your turn! Current player: ${this.currentPlayer}, You are: ${this.myPlayerNumber}`);
            return;
        }

        this.makeMove(row, col, this.currentPlayer);
    }

    makeMove(row, col, player) {
        if (this.gameOver || this.board[row][col] !== 0) {
            return false;
        }

        // Place stone
        this.board[row][col] = player;
        this.renderMove(row, col, player);

        // Check for captures
        const captured = this.checkAndPerformCaptures(row, col, player);
        // Each capture is a pair of 2 stones, so divide by 2 to get the number of pairs
        this.captures[player] += captured.length / 2;

        // Check win conditions
        let isWin = false;
        let winReason = null;
        
        if (this.checkFiveInRow(row, col, player)) {
            this.gameOver = true;
            isWin = true;
            winReason = 'five-in-row';
        }

        if (this.captures[player] >= 5) {
            this.gameOver = true;
            isWin = true;
            winReason = 'captures';
        }

        // Switch player (even if game is over, for consistency)
        this.currentPlayer = this.currentPlayer === 1 ? 2 : 1;

        // Always notify callbacks about the move (even if it's a winning move)
        // This ensures the other player receives the move
        if (this.callbacks.onMove) {
            this.callbacks.onMove(row, col, player, isWin, winReason);
        }
        
        // Update UI
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }

        // If it's a win, increment wins and notify the game over callback
        if (isWin) {
            this.wins[player]++;
            if (this.callbacks.onGameOver) {
                this.callbacks.onGameOver(player, winReason);
            }
            // Update UI with new win counts
            if (this.callbacks.onUpdate) {
                this.callbacks.onUpdate(this.getGameState());
            }
        }

        return true;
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

    renderMove(row, col, player) {
        const cell = document.querySelector(`[data-row="${row}"][data-col="${col}"]`);
        if (cell) {
            const stone = document.createElement('div');
            stone.className = `stone ${player === 1 ? 'black' : 'white'}`;
            cell.appendChild(stone);
        }
    }

    removeStone(row, col) {
        const cell = document.querySelector(`[data-row="${row}"][data-col="${col}"]`);
        if (cell) {
            const stone = cell.querySelector('.stone');
            if (stone) {
                stone.remove();
            }
        }
    }

    reset() {
        this.board = Array(this.boardSize).fill(null).map(() => Array(this.boardSize).fill(0));
        // Alternate starting player: odd games = Player 1, even games = Player 2
        this.currentPlayer = this.gameNumber % 2 === 1 ? 1 : 2;
        this.captures = { 1: 0, 2: 0 };
        this.gameOver = false;
        // Keep myPlayerNumber and wins - don't reset them
        this.initBoard();
        
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }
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
            gameOver: this.gameOver
        };
    }

    getWins() {
        return { ...this.wins };
    }

    setWins(wins) {
        this.wins = { ...wins };
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }
    }

    set onMove(callback) {
        this.callbacks.onMove = callback;
    }

    set onGameOver(callback) {
        this.callbacks.onGameOver = callback;
    }

    set onUpdate(callback) {
        this.callbacks.onUpdate = callback;
    }
}

