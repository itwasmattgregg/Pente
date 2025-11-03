class PenteGame {
    constructor() {
        this.boardSize = 19;
        this.board = Array(this.boardSize).fill(null).map(() => Array(this.boardSize).fill(0));
        this.currentPlayer = 1; // 1 = black, 2 = white
        this.captures = { 1: 0, 2: 0 };
        this.gameOver = false;
        this.callbacks = {
            onMove: null,
            onGameOver: null,
            onUpdate: null
        };
        
        this.initBoard();
    }

    initBoard() {
        const boardEl = document.getElementById('gameBoard');
        boardEl.innerHTML = '';
        boardEl.style.gridTemplateColumns = `repeat(${this.boardSize}, 1fr)`;
        boardEl.style.width = `${this.boardSize * 25}px`;
        boardEl.style.height = `${this.boardSize * 25}px`;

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
        this.captures[player] += captured.length;

        // Check win conditions
        if (this.checkFiveInRow(row, col, player)) {
            this.gameOver = true;
            if (this.callbacks.onGameOver) {
                this.callbacks.onGameOver(player, 'five-in-row');
            }
            return true;
        }

        if (this.captures[player] >= 5) {
            this.gameOver = true;
            if (this.callbacks.onGameOver) {
                this.callbacks.onGameOver(player, 'captures');
            }
            return true;
        }

        // Switch player
        this.currentPlayer = this.currentPlayer === 1 ? 2 : 1;

        // Notify callbacks
        if (this.callbacks.onMove) {
            this.callbacks.onMove(row, col, player);
        }
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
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
        this.currentPlayer = 1;
        this.captures = { 1: 0, 2: 0 };
        this.gameOver = false;
        this.initBoard();
        
        if (this.callbacks.onUpdate) {
            this.callbacks.onUpdate(this.getGameState());
        }
    }

    getGameState() {
        return {
            board: this.board.map(row => [...row]),
            currentPlayer: this.currentPlayer,
            captures: { ...this.captures },
            gameOver: this.gameOver
        };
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

