/**
 * operatorStatus.js
 * 
 * PURPOSE:
 * This module manages the network identity and communication status of the Operator interface.
 * It acts as the bridge between the Operator UI and the Network layer.
 * 
 * CORE RESPONSIBILITIES:
 * 1. Cell Identification: Manages which production cell (1-7) this device is assigned to.
 * 2. Status Broadcasting: Sends real-time updates (color status, parts count) to the Manager.
 * 3. Connection Handling: Initializes Network connection and visualizes connection state.
 * 4. Heartbeat: Sends periodic signals to the Manager to prove the operator is online.
 * 
 * USAGE:
 * - Imported by operator.html
 * - Used globally as `OperatorStatus`
 */

const OperatorStatus = {
    // --- State Properties ---
    cellId: null,             // Current Cell ID (1-7) assigned to this tablet
    currentStatus: 'offline', // Current operational state (idle, green, yellow, red, blue, purple)
    currentParts: 0,          // Local tracker for parts count (used in heartbeats)
    operatorName: null,       // Name of the currently logged-in operator
    heartbeatInterval: null,  // Timer ID for the 10s heartbeat loop

    // ==============================================================================
    // INITIALIZATION
    // ==============================================================================

    /**
     * Initializes the Operator Status module.
     * Binds UI events for the Cell Selector modal.
     */
    initUI() {
        // Bind selector events immediately so user can select a cell
        this.bindSelectorEvents();
    },

    /**
     * Establishes the Network connection.
     * Sets up listeners for connection events to update the UI status dot.
     */
    connect() {
        // Wait for App to handle Login/Cell logic
        Network.init();
        
        // --- UI Listeners for Connection State ---
        
        // When connected to the network
        Network.on('connected', (info) => {
            const dot = document.getElementById('connection-dot');
            if (dot) {
                // Update dot color: Green for LAN (fast), Orange for Relay (slower)
                dot.className = info.type === 'lan' ? 'lan' : 'relay';
            }
        });
        
        // When disconnected from the network
        Network.on('disconnected', () => {
            const dot = document.getElementById('connection-dot');
            if (dot) dot.className = 'disconnected'; // Red dot
        });

        // --- Heartbeat Loop ---
        // Send a status update every 10 seconds so the Manager knows we are alive.
        // If the Manager doesn't hear from us for ~30s, it marks us as Offline.
        this.heartbeatInterval = setInterval(() => this.broadcastHeartbeat(), 10000);
    },

    // ==============================================================================
    // CELL SELECTION LOGIC
    // ==============================================================================

    /**
     * Binds click events to the Cell Selector buttons.
     * Uses event delegation on the container for efficiency.
     */
    bindSelectorEvents() {
        const selector = document.getElementById('cell-selector');
        if (!selector) return;

        // Handler function for cell buttons
        const handler = (e) => {
            // Check if clicked element is a cell button
            const btn = e.target.closest('.cell-btn');
            if (btn) {
                const cell = btn.dataset.cell;
                console.log(`OperatorStatus: Cell ${cell} selected`);
                
                // Save selection and hide modal
                this.setCell(cell);
                this.hideCellSelector();
            }
        };

        // Listen for both click and touch events
        selector.addEventListener('click', handler);
        selector.addEventListener('pointerdown', handler);
    },

    /**
     * Shows the Cell Selector modal.
     * Called if no Cell ID is found in LocalStorage on startup.
     */
    showCellSelector() {
        const selector = document.getElementById('cell-selector');
        if (selector) selector.classList.remove('hidden');
    },

    /**
     * Hides and removes the Cell Selector modal from the DOM.
     * Called after a successful selection.
     */
    hideCellSelector() {
        const selector = document.getElementById('cell-selector');
        if (selector) {
            // Fade out visually
            selector.classList.add('hidden');
            selector.style.display = 'none';
            
            // Remove from DOM to prevent interference
            setTimeout(() => {
                if (selector && selector.parentNode) {
                    selector.parentNode.removeChild(selector);
                }
            }, 0);
        }
    },

    /**
     * Sets the Cell ID for this device.
     * Persists the ID to LocalStorage so it remembers next time.
     * @param {string|number} id - The cell number (e.g., 1, 2, "3")
     */
    setCell(id) {
        this.cellId = parseInt(id);
        localStorage.setItem('weldguard_cell_id', this.cellId);
        
        // Update the App Title to reflect the Cell ID
        const title = document.getElementById('app-title');
        if (title) title.textContent = `WELDGUARD - CELL ${this.cellId}`;
        
        // Note: We don't broadcast status here immediately. 
        // The main App logic will handle the initial status broadcast after login.
    },

    // ==============================================================================
    // NETWORK BROADCASTING
    // ==============================================================================

    /**
     * Generic wrapper to broadcast any data payload via Network.
     * @param {Object} data - The data to send
     */
    broadcast(data) {
        if (!this.cellId) return; // Don't broadcast if we don't know who we are
        Network.broadcast(data);
    },

    /**
     * Broadcasts a specific historical event (e.g., "Green State Ended").
     * Used by the Manager to build the timeline history.
     * 
     * @param {Object} eventObj - The event data { type, startTime, endTime, durationSec, note }
     */
    broadcastEvent(eventObj) {
        if (!this.cellId) return;
        
        // Create Unified Event Object
        const payload = {
            ...eventObj,
            cell: this.cellId,
            isLog: true // Flag that tells Manager this is a historical log entry, not a live status
        };
        
        Network.broadcast(payload);
    },

    /**
     * Broadcasts the current LIVE status of the cell.
     * Used by the Manager to update the Dashboard Grid (Color, Parts Count).
     * 
     * @param {string} type - The status color/type (e.g., 'green', 'red')
     * @param {number} startTime - Timestamp when this status began
     * @param {number} partsMade - Current parts count
     */
    broadcastStatus(type, startTime, partsMade) {
        if (!this.cellId) return;

        // Update local state tracking
        this.currentStatus = type;
        if (partsMade !== undefined) {
            this.currentParts = partsMade;
        }
        if (startTime) {
            this.currentStartTime = startTime;
        }
        
        // Construct Payload
        const payload = {
            cell: this.cellId,
            operator: this.operatorName,
            status: type,
            startTime: startTime, // Manager uses this to calculate "Active Duration"
            partsMade: this.currentParts,
            time: Math.floor(Date.now() / 1000) // Timestamp for heartbeat verification
        };
        
        Network.broadcast(payload);
    },

    /**
     * Periodically re-broadcasts the current state.
     * Ensures the Manager knows we are still online and has the latest counts.
     */
    broadcastHeartbeat() {
        // Only broadcast if we are not explicitly offline (e.g., end of shift)
        if (this.currentStatus !== 'offline') {
            const payload = {
                cell: this.cellId,
                operator: this.operatorName,
                status: this.currentStatus,
                startTime: this.currentStartTime, // Include start time for recovery if Manager reloads
                partsMade: this.currentParts,
                time: Math.floor(Date.now() / 1000)
            };
            Network.broadcast(payload);
        }
    }
};
