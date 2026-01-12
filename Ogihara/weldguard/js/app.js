// ==================================================================================
// WELDGUARD - OPERATOR APPLICATION LOGIC
// ==================================================================================
// This is the core logic for the Operator interface (operator.html).
// It handles:
// 1. Shift Management (Start/End Shift, Restore State)
// 2. Event Lifecycle (Start/End Production Events like Green, Red, etc.)
// 3. UI Updates (Timers, Banners, Parts Counter)
// 4. Interaction Logic (Button Clicks, Hold-to-Act)
// 5. Wake Lock (Preventing screen sleep)
// ==================================================================================

const App = {
    // --- STATE VARIABLES ---
    currentEvent: null, // Holds the active event object (e.g., { id, type: 'red', ... })
    updateInterval: null, // Reference to the 1-second UI update interval
    emergencyTimer: null, // Timer for emergency button logic (unused currently, but reserved)
    wakeLock: null, // Handle for the Screen Wake Lock API

    // --- PRODUCTION & SHIFT DATA ---
    partsCount: 0, // Total parts produced in the current shift
    operatorName: null, // Name of the current operator
    shiftStartTime: null, // Timestamp when the shift started
    greenStartTime: null, // Timestamp when the current 'Green' (working) state started
    accumulatedGreenTime: 0, // Total milliseconds spent in Green state this shift
    accumulatedDowntime: 0, // Total milliseconds spent in Non-Green states this shift
    shiftEvents: [], // Local log of all events in the current shift (for end-of-shift saving)

    // ==============================================================================
    // INITIALIZATION
    // ==============================================================================
    init() {
        console.log("App: Initializing...");
        
        // Initialize Helper Modules
        OperatorStatus.initUI(); // Sets up the Cell ID selector logic (but we control visibility)
        Timeline.clear(); 
        
        // Bind Event Listeners
        this.bindEvents(); 
        this.bindPartsEvents(); 
        this.bindShiftEvents(); 
        
        // State Machine for Startup
        this.checkStartupState();
    },

    checkStartupState() {
        const savedCell = localStorage.getItem('weldguard_cell_id');
        const savedName = localStorage.getItem('weldguard_operator');

        if (!savedCell) {
            // Step 1: Select Cell
            this.showCellSelector();
        } else if (!savedName) {
            // Step 2: Login (Cell is known)
            OperatorStatus.setCell(savedCell); // Ensure OperatorStatus knows the cell
            this.showLoginScreen();
        } else {
            // Step 3: Resume Session
            OperatorStatus.setCell(savedCell);
            this.startSession(savedName);
        }
    },

    showCellSelector() {
        OperatorStatus.showCellSelector();
        // The OperatorStatus module handles the click -> setCell -> hide logic.
        // We need to listen for when that is done to show the login screen.
        // We can override the setCell behavior or polling. 
        // Better: Let's modify OperatorStatus to emit an event or callback, 
        // but for now, we can use a simple poll or modify OperatorStatus.js.
        // Actually, let's just use the existing behavior but hook into it.
        
        // Wait for cell selection...
        const checkInterval = setInterval(() => {
            if (localStorage.getItem('weldguard_cell_id')) {
                clearInterval(checkInterval);
                const cellId = localStorage.getItem('weldguard_cell_id');
                OperatorStatus.setCell(cellId);
                this.showLoginScreen();
            }
        }, 200);
    },

    showLoginScreen() {
        const loginScreen = document.getElementById('login-screen');
        if (loginScreen) loginScreen.classList.remove('hidden');
        
        // Focus input
        const input = document.getElementById('operator-name-input');
        if (input) setTimeout(() => input.focus(), 100);
    },


    // Starts the operator session after name entry
    startSession(name) {
        this.operatorName = name;
        OperatorStatus.operatorName = name;
        
        // Connect to the WebSocket server (via OperatorStatus module)
        OperatorStatus.connect();
        
        // Restore any previous state (parts count, active event) from LocalStorage
        this.restoreState();

        // Start the main UI update loop (updates timers every 1 second)
        if (!this.updateInterval) {
            this.updateInterval = setInterval(() => this.updateUI(), 1000);
        }
        
        // Prevent the tablet/screen from going to sleep
        this.requestWakeLock();
        
        // Hide the Login Screen
        const loginScreen = document.getElementById('login-screen');
        if (loginScreen) loginScreen.classList.add('hidden');
        
        // Ensure shift start time is set
        if (!this.shiftStartTime) {
            this.shiftStartTime = Date.now();
            this.saveShiftState();
        }
        
        // Broadcast initial presence to Manager
        // Small delay to ensure WebSocket connection is open
        setTimeout(() => {
            OperatorStatus.broadcastStatus(this.currentEvent ? this.currentEvent.type : 'green', Date.now());
        }, 500);
    },

    // ==============================================================================
    // EVENT BINDING
    // ==============================================================================
    bindShiftEvents() {
        // LOGIN: Start Shift Button
        const nameInput = document.getElementById('operator-name-input');
        const startBtn = document.getElementById('btn-start-shift');
        
        if (startBtn && nameInput) {
            startBtn.addEventListener('click', () => {
                const name = nameInput.value.trim();
                if (name) {
                    this.setOperator(name);
                } else {
                    alert("Please enter your name.");
                }
            });
        }
        
        // LOGOUT: End Shift Button
        const endBtn = document.getElementById('btn-end-shift');
        if (endBtn) {
            // Use "Hold-to-Confirm" interaction (1.5 seconds) to prevent accidental clicks
            this.bindHoldAction(endBtn, () => {
                this.endShift();
            }, 1500);
        }
    },

    // Saves operator name and starts session
    setOperator(name) {
        localStorage.setItem('weldguard_operator', name);
        this.startSession(name);
    },

    // ==============================================================================
    // STATE MANAGEMENT (Persistence)
    // ==============================================================================
    restoreState() {
        const now = Date.now();
        
        // 1. Check Cell ID (Hardware Configuration)
        const savedCell = localStorage.getItem('weldguard_cell_id');
        if (savedCell) {
            OperatorStatus.setCell(savedCell);
            OperatorStatus.hideCellSelector();
        } else {
            // If no Cell ID, show the Cell Selector overlay
            OperatorStatus.showCellSelector();
            
            // Add listener to show login screen AFTER cell is selected
            document.querySelectorAll('.cell-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    setTimeout(() => {
                         if (!localStorage.getItem('weldguard_operator')) {
                            document.getElementById('login-screen').classList.remove('hidden');
                        }
                    }, 100);
                });
            });
        }
        
        // 2. Restore Shift Data (Parts, Times)
        const shiftData = localStorage.getItem('weldguard_shift_data');
        let shiftValid = false;
        
        if (shiftData) {
            try {
                const data = JSON.parse(shiftData);
                // Validity Check: If shift started > 12 hours ago, force a new shift
                if (now - data.shiftStartTime < 12 * 60 * 60 * 1000) {
                    this.partsCount = data.partsCount || 0;
                    this.shiftStartTime = data.shiftStartTime;
                    this.greenStartTime = data.greenStartTime;
                    this.accumulatedGreenTime = data.accumulatedGreenTime || 0;
                    this.accumulatedDowntime = data.accumulatedDowntime || 0;
                    this.shiftEvents = data.shiftEvents || []; 
                    shiftValid = true;
                    console.log("App: Restored shift data", data);
                }
            } catch (e) {
                console.error("App: Failed to restore shift data", e);
            }
        }

        // If no valid previous shift, start a new one
        if (!shiftValid) {
            console.log("App: Starting new shift");
            this.partsCount = 0;
            this.shiftStartTime = now;
            this.greenStartTime = now; // Assume starting in Green (Ready)
            this.accumulatedGreenTime = 0;
            this.accumulatedDowntime = 0;
            this.shiftEvents = [];
            this.saveShiftState();
        }

        // 3. Restore Active Event (if the browser was closed during a stoppage)
        const stored = localStorage.getItem('weldguard_active_event');
        if (stored) {
            try {
                const evt = JSON.parse(stored);
                // Only restore if event is recent (< 24h)
                if (now - evt.startTime < 86400000) {
                    this.currentEvent = evt;
                    this.updateHeader(evt.type); // Update visual header color
                    this.greenStartTime = null; // We are in an event, so not in Green
                    
                    console.log("App: Restored active event", evt);
                } else {
                    localStorage.removeItem('weldguard_active_event');
                }
            } catch (e) {
                console.error("App: Failed to restore active event", e);
            }
        }
        
        // Sync UI with restored data
        this.updatePartsUI();
    },
    
    // Save current shift metrics to LocalStorage
    saveShiftState() {
        const data = {
            partsCount: this.partsCount,
            shiftStartTime: this.shiftStartTime,
            greenStartTime: this.greenStartTime,
            accumulatedGreenTime: this.accumulatedGreenTime,
            accumulatedDowntime: this.accumulatedDowntime
        };
        localStorage.setItem('weldguard_shift_data', JSON.stringify(data));
    },

    // ==============================================================================
    // MAIN INTERACTION LOGIC
    // ==============================================================================
    bindEvents() {
        // Status Buttons (Red, Yellow, Blue, Purple, Green/White)
        const buttons = document.querySelectorAll('.action-btn');
        buttons.forEach(btn => {
            const type = btn.dataset.type;
            
            // Skip special buttons like 'send-note'
            if (btn.id === 'send-note') return;

            if (type === 'red') {
                // RED BUTTON: Requires Press-and-Hold (500ms) to prevent accidental triggers
                this.bindHoldAction(btn, () => this.handleStateChange('red'), 500);
            } else {
                // OTHER BUTTONS: Standard Click
                btn.addEventListener('click', () => this.handleStateChange(type));
            }
        });

        // "Send Note" Button
        const sendBtn = document.getElementById('send-note');
        if (sendBtn) {
            sendBtn.addEventListener('click', () => {
                this.attachNoteToCurrentEvent();
            });
        }
    },
    
    bindPartsEvents() {
        const btnPlus = document.getElementById('btn-parts-plus');
        const btnMinus = document.getElementById('btn-parts-minus');
        const input = document.getElementById('parts-input');
        
        if (btnPlus) {
            btnPlus.addEventListener('click', () => this.updateParts(this.partsCount + 1));
        }
        if (btnMinus) {
            btnMinus.addEventListener('click', () => this.updateParts(this.partsCount - 1));
        }
        if (input) {
            input.addEventListener('change', (e) => {
                const val = parseInt(e.target.value);
                if (!isNaN(val) && val >= 0) {
                    this.updateParts(val);
                }
            });
        }
    },
    
    // Updates parts count, saves state, and notifies Manager
    updateParts(newCount) {
        if (newCount < 0) newCount = 0;
        this.partsCount = newCount;
        this.updatePartsUI();
        this.saveShiftState();
        
        // Broadcast Update to Manager
        OperatorStatus.broadcastStatus(
            this.currentEvent ? this.currentEvent.type : 'green',
            this.currentEvent ? this.currentEvent.startTime : this.greenStartTime,
            this.partsCount
        );
    },
    
    updatePartsUI() {
        const input = document.getElementById('parts-input');
        if (input) input.value = this.partsCount;
    },

    // ==============================================================================
    // HELPER: HOLD-TO-ACT LOGIC
    // ==============================================================================
    // Implements a "Press and Hold" interaction with a visual progress bar.
    // Used for Red Emergency and End Shift buttons.
    bindHoldAction(btn, callback, duration = 500) {
        const holdDuration = duration;
        let pressTimer = null;
        
        // Create the progress bar element inside the button
        let progressBar = document.createElement('div');
        progressBar.className = 'hold-progress';
        btn.appendChild(progressBar);

        const startHold = (e) => {
            // Prevent default browser behaviors (text selection, context menu)
            if (e.cancelable) e.preventDefault();
            
            // Clear any existing timer
            if (pressTimer) clearTimeout(pressTimer);
            
            // Reset Progress Bar
            progressBar.style.transition = 'none';
            progressBar.style.width = '0%';
            
            // Force browser reflow to apply the reset immediately
            void progressBar.offsetWidth;
            
            // Start Animation
            progressBar.style.transition = `width ${holdDuration}ms linear`;
            progressBar.style.width = '100%';
            
            // Start Timer
            pressTimer = setTimeout(() => {
                callback(); // Execute the action
                
                // Haptic Feedback (Vibration)
                if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
                
                // Reset Visuals
                progressBar.style.transition = 'none';
                progressBar.style.width = '0%';
            }, holdDuration);
        };

        const endHold = () => {
            // Cancel if released too early
            if (pressTimer) {
                clearTimeout(pressTimer);
                pressTimer = null;
            }
            progressBar.style.transition = 'width 0.1s linear';
            progressBar.style.width = '0%';
        };

        // Bind Pointer Events (works for Mouse and Touch)
        btn.addEventListener('pointerdown', startHold);
        btn.addEventListener('pointerup', endHold);
        btn.addEventListener('pointerleave', endHold);
        btn.addEventListener('pointercancel', endHold);
        
        // Prevent Right-Click Menu
        btn.addEventListener('contextmenu', e => e.preventDefault());
    },

    // ==============================================================================
    // CORE EVENT LOGIC
    // ==============================================================================
    handleStateChange(newType) {
        // 1. Debounce: If clicking the same active state, ignore.
        if (this.currentEvent && this.currentEvent.type === newType) {
            console.log("App: Already in state " + newType);
            return;
        }
        
        // 2. State Transition Logic
        
        // If we are currently in an event (Red, Yellow, etc.), close it first.
        if (this.currentEvent) {
            this.endCurrentEvent();
        }

        // If the NEW state is NOT Green/Connected, start a new Event object.
        if (newType !== 'green' && newType !== 'connected') {
            this.startEvent(newType);
        } else {
            // "Green" means "Working Normally".
            // We update status to Manager, but we don't track it as a "Downtime Event".
            OperatorStatus.broadcastStatus('green', Date.now());
            this.updateHeader('green');
        }
        
        // Haptic Feedback
        if (navigator.vibrate) navigator.vibrate(50);
    },

    // Starts a new downtime event (Red, Yellow, Blue, Purple)
    startEvent(type) {
        const cellId = OperatorStatus.cellId;
        if (!cellId) {
            alert("Please select a Cell ID first.");
            return;
        }

        const now = Date.now();
        this.currentEvent = {
            id: `${now}-${cellId}`, // Unique ID
            cell: cellId,
            type: type,
            startTime: now,
            endTime: null,
            durationSec: null,
            note: null
        };

        // Save to LocalStorage (persistence against reload)
        localStorage.setItem('weldguard_active_event', JSON.stringify(this.currentEvent));

        // Update UI Header Color
        this.updateHeader(type);
        
        // Notify Manager: Update Live Status
        OperatorStatus.broadcastStatus(type, now);
        
        // Notify Manager: Log "Start Event"
        OperatorStatus.broadcastEvent(this.currentEvent);
    },

    // Ends the currently active event
    endCurrentEvent() {
        if (!this.currentEvent) return;

        const now = Date.now();
        const durationMs = now - this.currentEvent.startTime;
        const durationSec = Math.floor(durationMs / 1000);

        // Check if user typed a note
        const noteInput = document.getElementById('note-input');
        const noteText = noteInput.value.trim();
        
        // Create Finalized Event Object
        const completedEvent = {
            ...this.currentEvent,
            endTime: now,
            durationSec: durationSec,
            note: noteText || this.currentEvent.note // Use new note or existing one
        };

        // Add to Local History (Timeline)
        Timeline.renderEvent(completedEvent);
        Storage.addEvent(completedEvent);

        // Send Finalized Event to Manager (for logging)
        OperatorStatus.broadcastEvent(completedEvent);

        // Cleanup Active State
        this.currentEvent = null;
        localStorage.removeItem('weldguard_active_event');
        
        // Clear Note Input
        if (noteText) noteInput.value = '';
    },
    
    // Attaches a note to the ACTIVE event without ending it
    attachNoteToCurrentEvent() {
        const noteInput = document.getElementById('note-input');
        const text = noteInput.value.trim();
        if (!text) return;

        if (this.currentEvent) {
            // Case 1: Active Event exists. Update it.
            this.currentEvent.note = text;
            localStorage.setItem('weldguard_active_event', JSON.stringify(this.currentEvent));
            
            // Broadcast update
            OperatorStatus.broadcastEvent(this.currentEvent);
            
            // Visual Feedback ("Sent!")
            const btn = document.getElementById('send-note');
            const originalText = btn.textContent;
            btn.textContent = "Sent!";
            setTimeout(() => btn.textContent = originalText, 1000);
            
            noteInput.value = ''; 
        } else {
            // Case 2: No active event (Green). Send as a standalone Note Log.
             const noteEvent = {
                id: `note-${Date.now()}`,
                cell: OperatorStatus.cellId,
                type: 'note',
                startTime: Date.now(),
                endTime: Date.now(),
                durationSec: 0,
                note: text
            };
            OperatorStatus.broadcastEvent(noteEvent);
            Timeline.renderEvent(noteEvent);
            noteInput.value = '';
        }
    },

    // Updates the color of the top header and banner
    updateHeader(type) {
        const header = document.querySelector('.app-header');
        // Reset classes
        header.className = 'app-header'; 
        header.classList.add(`status-${type}`);
        
        const label = document.getElementById('shift-status');
        if (label) label.textContent = type.toUpperCase();
        
        // Handle "Status Banner" (the large colored block for events)
        const banner = document.getElementById('status-banner');
        const bannerStatus = document.getElementById('banner-status');
        
        // Hide banner for Green/Neutral states, Show for Alert states
        if (type === 'green' || type === 'connected' || type === 'white' || type === 'offline') {
            banner.classList.add('hidden');
        } else {
            banner.classList.remove('hidden');
            banner.className = 'status-banner';
            banner.classList.add(`status-${type}`);
            bannerStatus.textContent = type.toUpperCase();
        }
    },

    // ==============================================================================
    // UI UPDATES (Run every second)
    // ==============================================================================
    updateUI() {
        // 1. Update Clock
        const clockEl = document.getElementById('clock');
        if (clockEl) {
            clockEl.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        }

        // 2. Update Event Timer (if active)
        if (this.currentEvent) {
            const diff = Date.now() - this.currentEvent.startTime;
            const minutes = Math.floor(diff / 60000);
            const seconds = Math.floor((diff % 60000) / 1000);
            const timeStr = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
            
            // Update Main Timer & Banner Timer
            const timerDisplay = document.getElementById('timer-display');
            if (timerDisplay) timerDisplay.textContent = timeStr;
            
            const bannerTimer = document.getElementById('banner-timer');
            if (bannerTimer) bannerTimer.textContent = timeStr;
            
            const stateLabel = document.getElementById('state-label');
            if (stateLabel) stateLabel.textContent = this.currentEvent.type.toUpperCase();
            
        } else {
            // Green / Idle State
            const timerDisplay = document.getElementById('timer-display');
            if (timerDisplay) timerDisplay.textContent = "--:--";
            
            const stateLabel = document.getElementById('state-label');
            if (stateLabel) stateLabel.textContent = "READY / WORKING";
        }
        
        // 3. Update Performance Metrics (Working Time vs Downtime)
        this.updatePerformanceMetrics();
    },
    
    updatePerformanceMetrics() {
        const now = Date.now();
        let totalGreenTime = this.accumulatedGreenTime;
        let totalDowntime = this.accumulatedDowntime;
        
        // Add current ongoing state duration to totals dynamically
        if (this.currentEvent) {
            totalDowntime += (now - this.currentEvent.startTime);
        } else if (this.greenStartTime) {
            totalGreenTime += (now - this.greenStartTime);
        }
        
        // Helper: Format MS to H:M
        const formatTime = (ms) => {
            const totalSec = Math.floor(ms / 1000);
            const h = Math.floor(totalSec / 3600);
            const m = Math.floor((totalSec % 3600) / 60);
            return `${h}h ${m}m`;
        };
        
        const elWorked = document.getElementById('perf-worked');
        const elDowntime = document.getElementById('perf-downtime');
        const elPPH = document.getElementById('perf-pph');
        
        if (elWorked) elWorked.textContent = formatTime(totalGreenTime);
        if (elDowntime) elDowntime.textContent = formatTime(totalDowntime);
        
        // Calculate PPH (Parts Per Hour) based on Working Time
        const hoursWorked = totalGreenTime / 3600000;
        
        if (elPPH) {
            if (hoursWorked < 0.016) { // Less than 1 minute
                elPPH.textContent = "—";
            } else {
                const pph = this.partsCount / hoursWorked;
                elPPH.textContent = pph.toFixed(0);
            }
        }
    },
    
    // ==============================================================================
    // SHIFT END LOGIC
    // ==============================================================================
    endShift() {
        // 1. Close current event if any
        if (this.currentEvent) {
            this.endCurrentEvent();
        }
        
        // 2. Prepare Log Data Object
        const logData = {
            cell: OperatorStatus.cellId,
            operator: this.operatorName,
            shiftStartTime: this.shiftStartTime,
            shiftEndTime: Date.now(),
            partsMade: this.partsCount,
            accumulatedGreenTime: this.accumulatedGreenTime,
            accumulatedDowntime: this.accumulatedDowntime,
            events: this.shiftEvents
        };
        
        // 3. Send Log to Server (Saved to JSON file)
        OperatorStatus.broadcast({
            type: 'save_shift_log',
            data: logData
        });
        
        // 4. Notify Manager of Reset (Go Offline)
        OperatorStatus.broadcastStatus('offline', null, 0);
        
        // 5. Clear Local State
        localStorage.removeItem('weldguard_shift_data');
        localStorage.removeItem('weldguard_active_event');
        localStorage.removeItem('weldguard_operator');
        // Clear Cell ID so the next user must select it again (per user request)
        localStorage.removeItem('weldguard_cell_id');
        
        // 6. Hard Reset to ensure clean slate
        console.log("App: Shift ended. Reloading application.");
        window.location.reload();
    },

    // ==============================================================================
    // UTILITIES
    // ==============================================================================
    // Request Screen Wake Lock to prevent device from sleeping
    async requestWakeLock() {
        if ('wakeLock' in navigator) {
            try {
                this.wakeLock = await navigator.wakeLock.request('screen');
                console.log('Wake Lock active');
                this.wakeLock.addEventListener('release', () => {
                    console.log('Wake Lock released');
                });
            } catch (err) {
                console.error(`${err.name}, ${err.message}`);
            }
        }
    }
};

// Start App when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    App.init();
});
