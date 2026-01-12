// ==================================================================================
// WELDGUARD - MANAGER DASHBOARD LOGIC
// ==================================================================================
// This script controls the Manager Dashboard (manager.html).
// It acts as the central monitoring hub, receiving real-time updates from all operators.
//
// Key Features:
// 1. Grid View: Displays 7 operator cells with live status (Color, Parts, Timer).
// 2. Real-time Updates: Listens for WebSocket (Network) messages from Operator tablets.
// 3. Detail View: Clicking a cell opens a modal with charts and logs.
// 4. History: Fetches and displays past shift logs from the server API.
// 5. Offline Detection: Automatically marks cells as "OFFLINE" if no heartbeat is received.
// ==================================================================================

const ManagerBoard = {
    // --- STATE VARIABLES ---
    cells: {}, // Stores state for each cell (1-7). Structure:
               // { status, startTime, element, lastUpdate, partsMade, history, accumulatedGreenTime, accumulatedDowntime }
    
    lastMessages: {}, // Cache for duplicate message protection: cellId -> { type, timestamp }
    processedEventIds: new Set(), // Set of Event IDs already logged to prevent duplicates in the "Live Activity Log"
    currentOpenCell: null, // Track which cell's detail modal is currently open (null if none)
    
    // --- STATUS CONFIGURATION ---
    // Maps internal status codes to UI labels and CSS classes
    statusMap: {
        'offline': { label: 'OFFLINE', class: 'status-grey' },
        'grey': { label: 'OFFLINE', class: 'status-grey' },
        'connected': { label: 'CONNECTED', class: 'status-white' },
        'white': { label: 'CONNECTED', class: 'status-white' },
        'green': { label: 'WORKING', class: 'status-green' },
        'yellow': { label: 'ATTENTION', class: 'status-yellow' },
        'red': { label: 'EMERGENCY', class: 'status-red' },
        'blue': { label: 'BATHROOM', class: 'status-blue' },
        'purple': { label: 'BREAK', class: 'status-purple' }
    },

    // ==============================================================================
    // INITIALIZATION
    // ==============================================================================
    init() {
        console.log("ManagerBoard: Initializing...");
        
        // Build the 7-cell grid
        this.initGrid();
        
        // Initialize WebSocket (Network) Connection
        Network.init();
        
        // Bind WebSocket Event Listeners
        Network.on('message', (data) => this.handleMessage(data));
        Network.on('connected', () => this.updateConnectionStatus(true));
        Network.on('disconnected', () => this.updateConnectionStatus(false));

        // Start Background Loops
        setInterval(() => this.checkOfflineStatus(), 5000); // Check for lost connections every 5s
        setInterval(() => this.updateTimers(), 1000); // Update duration timers every 1s

        // UI Event Listeners (Modals)
        document.getElementById('btn-close-modal').addEventListener('click', () => {
            document.getElementById('cell-detail-modal').close();
            this.currentOpenCell = null;
        });

        // History Modal Logic
        document.getElementById('btn-history').addEventListener('click', () => this.openHistoryModal());
        document.getElementById('btn-close-history').addEventListener('click', () => {
            document.getElementById('history-modal').close();
        });
    },

    // Generates the HTML for the 7 grid cells
    initGrid() {
        const container = document.getElementById('grid-container');
        container.innerHTML = '';
        
        // Create Cells 1 through 7
        for (let i = 1; i <= 7; i++) {
            const cellEl = document.createElement('div');
            cellEl.id = `cell-${i}`;
            cellEl.className = 'grid-cell status-grey'; // Default to Offline
            cellEl.style.cursor = 'pointer';
            
            // Cell HTML Structure
            cellEl.innerHTML = `
                <div class="cell-id">${i}</div>
                <div class="cell-operator" style="font-size: 1.1rem; color: #b0b0b0; margin-bottom: 8px; font-weight: bold;">--</div>
                <div class="status-label">OFFLINE</div>
                <div class="last-update">--:--</div>
                <div class="active-duration" style="font-size: 1.2rem; font-weight: bold; margin-top: 8px; display: none;">00:00</div>
                <div class="cell-parts" style="margin-top: 8px; font-size: 1rem; color: #b0b0b0;">Parts: 0</div>
            `;
            
            // Add click listener for detail view
            cellEl.addEventListener('click', () => this.openCellDetail(i));

            container.appendChild(cellEl);
            
            // Initialize internal state object for this cell
            this.cells[i] = {
                status: 'offline',
                startTime: null,
                lastUpdate: 0,
                element: cellEl,
                partsMade: 0,
                operator: null,
                history: [], // Local history for this session
                accumulatedGreenTime: 0,
                accumulatedDowntime: 0
            };
        }
    },

    // ==============================================================================
    // MESSAGE HANDLING (Real-time Updates)
    // ==============================================================================
    handleMessage(data) {
        // 1. Duplicate Protection (Debounce 1s for status updates)
        if (data.cell) {
            const last = this.lastMessages[data.cell];
            // Ignore if same status received within 1 second (prevents network echoes)
            if (!data.isLog && last && last.type === data.status && (Date.now() - last.timestamp < 1000)) {
                console.log(`Ignored duplicate message for Cell ${data.cell}`);
                return;
            }
            if (!data.isLog) {
                this.lastMessages[data.cell] = { type: data.status, timestamp: Date.now() };
            }
        }

        // 2. Handle "Log Event" (Finished events sent for logging)
        if (data.isLog) {
            this.addLogEntry(data); // Add to the scrolling "Live Activity Log" at the bottom
            
            // Also add to cell-specific history
            if (data.cell && this.cells[data.cell]) {
                this.cells[data.cell].history.unshift(data);
                // If the detail modal for this cell is open, refresh it
                if (this.currentOpenCell === data.cell) {
                    this.updateDetailView();
                }
            }
            return; 
        }

        // 3. Handle Live Status Update (Heartbeat or State Change)
        if (data.status && data.cell) {
            this.updateCell(data);
        }
    },

    // Updates the state and visual representation of a cell
    updateCell(data) {
        const cellId = data.cell;
        const status = data.status;
        const startTime = data.startTime;
        
        const cell = this.cells[cellId];
        if (!cell) return;

        // Update basic state
        cell.status = status;
        cell.lastUpdate = Date.now(); // Update heartbeat timestamp
        
        // Update parts count if provided
        if (data.partsMade !== undefined) {
            cell.partsMade = data.partsMade;
        }

        // Update operator name if provided
        if (data.operator) {
            cell.operator = data.operator;
        }

        // Update Event Start Time (for duration calculation)
        if (startTime) {
            cell.startTime = startTime;
        } else if (status === 'green' || status === 'offline') {
            cell.startTime = null; // Green/Offline usually don't have a "count up" timer in this view
        }

        // Render the Grid Cell
        this.renderCell(cellId);
        
        // If this cell is currently open in modal, refresh the modal content
        if (this.currentOpenCell === cellId) {
            this.updateDetailView();
        }
    },

    // Renders the specific grid cell DOM element
    renderCell(cellId) {
        const cell = this.cells[cellId];
        const el = cell.element;
        const config = this.statusMap[cell.status] || this.statusMap['grey'];

        // Update CSS Class (Color)
        el.className = `grid-cell ${config.class}`;
        
        // Update Text Label
        el.querySelector('.status-label').textContent = config.label;
        
        // Update Operator Name
        const opEl = el.querySelector('.cell-operator');
        if (opEl) {
            // If offline, clear the name (User Request)
            if (cell.status === 'offline') {
                opEl.textContent = "--";
                cell.operator = null; 
            } else {
                opEl.textContent = cell.operator || "--";
            }
        }

        // Update Last Heartbeat Timestamp
        const date = new Date(cell.lastUpdate);
        el.querySelector('.last-update').textContent = date.toLocaleTimeString();

        // Update Parts Count Display
        const partsEl = el.querySelector('.cell-parts');
        if (partsEl) {
            partsEl.textContent = `Parts: ${cell.partsMade}`;
            // Dim text if offline
            partsEl.style.color = cell.status === 'offline' ? '#666' : '#fff';
        }

        // Update Duration Timer Visibility (Only show for active stoppages)
        const durEl = el.querySelector('.active-duration');
        if (cell.status !== 'green' && cell.status !== 'offline' && cell.status !== 'connected' && cell.startTime) {
            durEl.style.display = 'block';
            this.updateCellTimer(cell); // Trigger immediate update
        } else {
            durEl.style.display = 'none';
        }
    },

    // ==============================================================================
    // TIMERS & OFFLINE CHECKS
    // ==============================================================================
    
    // Called every second to update "Time in State" counters
    updateTimers() {
        Object.values(this.cells).forEach(cell => {
            if (cell.status !== 'green' && cell.status !== 'offline' && cell.status !== 'connected' && cell.startTime) {
                this.updateCellTimer(cell);
            }
        });
    },

    // Formats and updates the timer text for a single cell
    updateCellTimer(cell) {
        const diff = Date.now() - cell.startTime;
        if (diff < 0) return; // Protect against clock skew
        
        const minutes = Math.floor(diff / 60000);
        const seconds = Math.floor((diff % 60000) / 1000);
        const timeStr = `${minutes}m ${seconds.toString().padStart(2, '0')}s`;
        
        const durEl = cell.element.querySelector('.active-duration');
        if (durEl) durEl.textContent = timeStr;
    },

    // Called every 5 seconds to detect lost connections
    checkOfflineStatus() {
        const now = Date.now();
        const TIMEOUT_MS = 25000; // 25 seconds without heartbeat = Offline
        
        Object.keys(this.cells).forEach(cellId => {
            const cell = this.cells[cellId];
            
            // If already offline, skip
            if (cell.status === 'offline' || cell.status === 'grey') return;

            // Check if last update was too long ago
            if (now - cell.lastUpdate > TIMEOUT_MS) {
                console.log(`Cell ${cellId} timed out`);
                cell.status = 'offline';
                this.renderCell(cellId);
            }
        });
    },

    // Adds a row to the global "Live Activity Log" table
    addLogEntry(event) {
        // Prevent duplicate entries
        if (this.processedEventIds.has(event.id)) return;
        this.processedEventIds.add(event.id);

        const tbody = document.getElementById('logs-body');
        const row = document.createElement('tr');
        
        // Format Timestamps
        const start = new Date(event.startTime).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
        let end = '-';
        let duration = '-';
        
        if (event.endTime) {
            end = new Date(event.endTime).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
            
            const m = Math.floor(event.durationSec / 60);
            const s = event.durationSec % 60;
            duration = `${m}m ${s}s`;
        } else if (event.type === 'note') {
             end = start;
             duration = 'N/A';
        }

        // Color class for the Event Type badge
        const colorClass = `log-${event.type}`;
        
        row.innerHTML = `
            <td class="log-cell-id">${event.cell}</td>
            <td class="log-type ${colorClass}">${event.type.toUpperCase()}</td>
            <td>${start}</td>
            <td>${end}</td>
            <td class="log-duration">${duration}</td>
            <td>${event.note || ''}</td>
        `;

        // Prepend to show newest first
        tbody.prepend(row);
        
        // Limit log size to last 50 entries
        if (tbody.children.length > 50) {
            tbody.lastElementChild.remove();
        }
    },

    // Updates the connection indicator in the header
    updateConnectionStatus(connected) {
        const el = document.getElementById('connection-status');
        if (connected) {
            el.textContent = "Live Monitor (Connected)";
            el.style.color = "#4CAF50";
        } else {
            el.textContent = "Reconnecting...";
            el.style.color = "#F44336";
        }
    },

    // ==============================================================================
    // DETAIL VIEW (MODAL)
    // ==============================================================================
    
    // Opens the detail modal for a specific cell
    openCellDetail(cellId) {
        this.currentOpenCell = cellId;
        const modal = document.getElementById('cell-detail-modal');
        document.getElementById('modal-title').textContent = `CELL ${cellId} DETAIL`;
        
        // Reset Label if it was changed by History View
        const statusLabel = document.getElementById('detail-status').previousElementSibling;
        if (statusLabel) statusLabel.textContent = "Status";

        this.updateDetailView();
        modal.showModal();
    },

    // Populates the detail modal with live data
    updateDetailView() {
        if (!this.currentOpenCell) return;
        
        const cell = this.cells[this.currentOpenCell];
        
        // 1. Status Label
        const statusEl = document.getElementById('detail-status');
        const config = this.statusMap[cell.status] || this.statusMap['grey'];
        statusEl.textContent = config.label;
        statusEl.className = 'stat-value'; // Reset class
        statusEl.style.color = config.class === 'status-white' ? '#fff' : 
                               config.class === 'status-grey' ? '#666' : 
                               `var(--color-${cell.status})`;

        // 2. Parts Count
        document.getElementById('detail-parts').textContent = cell.partsMade;

        // 3. PPH (Parts Per Hour) - Placeholder
        document.getElementById('detail-pph').textContent = "--"; 
        
        // 4. Calculate Statistics (Downtime, Stoppages)
        let totalDowntimeSec = 0;
        let stoppageCount = 0;
        let workingTimeSec = 0;
        
        // Sum up history
        cell.history.forEach(evt => {
            if (evt.type !== 'green' && evt.type !== 'connected' && evt.type !== 'offline' && evt.type !== 'note') {
                stoppageCount++;
                if (evt.durationSec) {
                    totalDowntimeSec += evt.durationSec;
                }
            } else if (evt.type === 'green' && evt.durationSec) {
                workingTimeSec += evt.durationSec;
            }
        });
        
        // Add current active state duration
        if (cell.status !== 'green' && cell.status !== 'offline' && cell.status !== 'connected' && cell.startTime) {
             totalDowntimeSec += Math.floor((Date.now() - cell.startTime) / 1000);
             stoppageCount++; // Count current stoppage
        } else if (cell.status === 'green' && cell.startTime) {
             workingTimeSec += Math.floor((Date.now() - cell.startTime) / 1000);
        }
        
        // Format & Display Stats
        const dh = Math.floor(totalDowntimeSec / 3600);
        const dm = Math.floor((totalDowntimeSec % 3600) / 60);
        document.getElementById('detail-downtime').textContent = `${dh}h ${dm}m`;
        document.getElementById('detail-stoppages').textContent = stoppageCount;

        // Average Stoppage Time
        let avgStoppageSec = 0;
        if (stoppageCount > 0) {
            avgStoppageSec = totalDowntimeSec / stoppageCount;
        }
        const am = Math.floor(avgStoppageSec / 60);
        const as = Math.floor(avgStoppageSec % 60);
        document.getElementById('detail-avg-stoppage').textContent = `${am}m ${as}s`;

        // PPM (Parts Per Minute - based on Working Time)
        let ppm = 0;
        if (workingTimeSec > 60) {
            ppm = cell.partsMade / (workingTimeSec / 60);
        }
        document.getElementById('detail-ppm').textContent = ppm.toFixed(2);

        // PPH (Parts Per Hour - based on Total Shift Time)
        let pph = 0;
        let shiftDurationHours = 0;
        if (cell.history.length > 0 || cell.startTime) {
            // Find earliest time
            let earliest = cell.startTime || Date.now();
            if (cell.history.length > 0) {
                const last = cell.history[cell.history.length - 1];
                if (last.startTime < earliest) earliest = last.startTime;
            }
            const diffHr = (Date.now() - earliest) / 3600000;
            if (diffHr > 0.1) { // Avoid spike at start
                pph = cell.partsMade / diffHr;
            }
        }
        document.getElementById('detail-pph').textContent = pph.toFixed(1);

        // Est Output (Ideal Rate = PPM * 60)
        const estOutput = ppm * 60;
        document.getElementById('detail-est-output').textContent = Math.floor(estOutput);

        // 5. Render Charts (Canvas)
        this.renderCharts(cell);

        // 6. Render History Table in Modal
        this.renderHistoryTable(cell);
    },

    // Renders the list of events inside the detail modal
    renderHistoryTable(cell) {
        const tbody = document.getElementById('detail-history-body');
        tbody.innerHTML = '';
        
        cell.history.forEach(evt => {
            const row = document.createElement('tr');
            const start = new Date(evt.startTime).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
            
            let dur = '-';
            if (evt.durationSec) {
                const m = Math.floor(evt.durationSec / 60);
                const s = evt.durationSec % 60;
                dur = `${m}m ${s}s`;
            }
            
            // Color dot
            const color = this.statusMap[evt.type]?.class || '';
            let typeHtml = `<span class="${color.replace('status-', 'log-')}">${evt.type.toUpperCase()}</span>`;
            
            row.innerHTML = `
                <td>${typeHtml}</td>
                <td>${start}</td>
                <td style="font-family: monospace;">${dur}</td>
                <td>${evt.note || ''}</td>
            `;
            tbody.appendChild(row);
        });
    },

    // ==============================================================================
    // HISTORY & LOGS (Server API Integration)
    // ==============================================================================

    // Fetches list of saved shift logs from the server
    openHistoryModal() {
        const modal = document.getElementById('history-modal');
        const listBody = document.getElementById('history-list-body');
        listBody.innerHTML = '<tr><td colspan="6" style="padding: 10px; text-align: center;">Loading...</td></tr>';
        
        // Show modal immediately
        if (modal) modal.showModal();

        // API Call
        fetch('/api/history')
            .then(res => {
                if (!res.ok) throw new Error("Failed to fetch history list");
                return res.json();
            })
            .then(files => {
                listBody.innerHTML = '';
                if (!files || files.length === 0) {
                    listBody.innerHTML = '<tr><td colspan="6" style="padding: 10px; text-align: center;">No history logs found.</td></tr>';
                    return;
                }
                
                // Parse filenames to display readable info
                files.forEach(file => {
                    // Filename Format: shift_YYYY-MM-DD_HH-MM-SS_cellX_OperatorName.json
                    const raw = file.replace('shift_', '').replace('.json', '');
                    const parts = raw.split('_');
                    
                    if (parts.length < 3) return; // Skip malformed
                    
                    const dateStr = parts[0];
                    const timeStr = parts[1].replace(/-/g, ':');
                    const cellStr = parts[2].replace('cell', '');
                    
                    let opName = "--";
                    if (parts.length > 3) {
                        opName = parts.slice(3).join(' ');
                    }
                    
                    const row = document.createElement('tr');
                    row.style.borderBottom = '1px solid #333';
                    row.innerHTML = `
                        <td style="padding: 10px;">${dateStr}</td>
                        <td style="padding: 10px;">${cellStr}</td>
                        <td style="padding: 10px;">${opName}</td>
                        <td style="padding: 10px;">--</td>
                        <td style="padding: 10px;">--</td>
                        <td style="padding: 10px;">
                            <button class="view-btn" data-file="${file}" style="background: #2196F3; color: #fff; border: none; padding: 5px 10px; border-radius: 4px; cursor: pointer;">VIEW</button>
                        </td>
                    `;
                    listBody.appendChild(row);
                });

                // Bind "VIEW" buttons to load specific log
                document.querySelectorAll('.view-btn').forEach(btn => {
                    btn.addEventListener('click', (e) => {
                        this.loadHistoryLog(e.target.dataset.file);
                    });
                });
            })
            .catch(err => {
                console.error("History Error:", err);
                listBody.innerHTML = `<tr><td colspan="6" style="padding: 10px; text-align: center; color: #f44336;">Error: ${err.message}</td></tr>`;
            });
    },

    // Loads a specific log file and displays it in the Detail Modal
    loadHistoryLog(filename) {
        fetch(`/api/history/${filename}`)
            .then(res => res.json())
            .then(data => {
                this.openStaticDetail(data);
            })
            .catch(err => {
                alert("Error loading log details: " + err);
            });
    },

    // Adapts the Detail Modal to show static historical data instead of live data
    openStaticDetail(data) {
        const modal = document.getElementById('cell-detail-modal');
        const dateStr = new Date(data.shiftEndTime).toLocaleDateString();
        document.getElementById('modal-title').textContent = `HISTORY: ${dateStr} - CELL ${data.cell}`;
        
        // Create a Mock Cell object to reuse the existing render logic
        const mockCell = {
            status: 'offline', // History is always static/offline
            startTime: null,
            partsMade: data.partsMade,
            operator: data.operator,
            history: data.events || [],
            partsHistory: [], 
        };
        
        // Manually update DOM elements (since updateDetailView relies on this.cells)
        
        // 1. Status Label -> Operator Name
        const statusLabel = document.getElementById('detail-status').previousElementSibling;
        if (statusLabel) statusLabel.textContent = "Operator";
        
        const statusEl = document.getElementById('detail-status');
        statusEl.textContent = data.operator || "Unknown";
        statusEl.style.color = "#fff";
        
        // 2. Parts
        document.getElementById('detail-parts').textContent = data.partsMade;
        
        // 3. Recalculate Stats for this log
        let totalDowntimeSec = 0;
        let stoppageCount = 0;
        let workingTimeSec = 0;
        
        mockCell.history.forEach(evt => {
            if (evt.type !== 'green' && evt.type !== 'connected' && evt.type !== 'offline' && evt.type !== 'note') {
                stoppageCount++;
                if (evt.durationSec) {
                    totalDowntimeSec += evt.durationSec;
                }
            } else if (evt.type === 'green' && evt.durationSec) {
                workingTimeSec += evt.durationSec;
            }
        });
        
        const dh = Math.floor(totalDowntimeSec / 3600);
        const dm = Math.floor((totalDowntimeSec % 3600) / 60);
        document.getElementById('detail-downtime').textContent = `${dh}h ${dm}m`;
        document.getElementById('detail-stoppages').textContent = stoppageCount;
        
        // Avg Stoppage
        let avgStoppageSec = 0;
        if (stoppageCount > 0) {
            avgStoppageSec = totalDowntimeSec / stoppageCount;
        }
        const am = Math.floor(avgStoppageSec / 60);
        const as = Math.floor(avgStoppageSec % 60);
        document.getElementById('detail-avg-stoppage').textContent = `${am}m ${as}s`;
        
        // PPM
        let ppm = 0;
        if (workingTimeSec > 60) {
            ppm = data.partsMade / (workingTimeSec / 60);
        }
        document.getElementById('detail-ppm').textContent = ppm.toFixed(2);
        
        // PPH
        let pph = 0;
        if (data.shiftStartTime && data.shiftEndTime) {
             const durationHr = (data.shiftEndTime - data.shiftStartTime) / 3600000;
             if (durationHr > 0.1) {
                 pph = data.partsMade / durationHr;
             }
        }
        document.getElementById('detail-pph').textContent = pph.toFixed(1);
        
        document.getElementById('detail-est-output').textContent = "—"; // Not relevant for history

        // Reuse Renderers
        this.renderCharts(mockCell);
        this.renderHistoryTable(mockCell);
        
        modal.showModal();
    },

    // ==============================================================================
    // CHARTS (Canvas API)
    // ==============================================================================
    renderCharts(cell) {
        // --- 1. Parts Velocity Chart (Line Chart) ---
        const ctxParts = document.getElementById('chart-parts').getContext('2d');
        const wP = ctxParts.canvas.width;
        const hP = ctxParts.canvas.height;
        ctxParts.clearRect(0, 0, wP, hP);
        
        // Note: Currently we don't store time-series parts data, so this is a placeholder or simplified view.
        // If 'partsHistory' existed, we would draw it here.
        if (cell.partsHistory && cell.partsHistory.length > 1) {
             // ... (Logic to draw line chart) ...
        } else {
             // Placeholder Text
             ctxParts.fillStyle = '#666';
             ctxParts.font = "14px Arial";
             ctxParts.textAlign = "center";
             ctxParts.fillText("Waiting for data...", wP/2, hP/2);
        }
        
        // --- 2. Time Distribution Chart (Donut Chart) ---
        const ctxDist = document.getElementById('chart-dist').getContext('2d');
        const wD = ctxDist.canvas.width;
        const hD = ctxDist.canvas.height;
        ctxDist.clearRect(0, 0, wD, hD);
        
        // Calculate totals for each state
        const distribution = {
            green: 0,
            yellow: 0,
            red: 0,
            blue: 0,
            purple: 0
        };
        
        cell.history.forEach(evt => {
            if (distribution[evt.type] !== undefined && evt.durationSec) {
                distribution[evt.type] += evt.durationSec;
            }
        });
        
        // Add active state
        if (distribution[cell.status] !== undefined && cell.startTime) {
             distribution[cell.status] += (Date.now() - cell.startTime) / 1000;
        }
        
        const total = Object.values(distribution).reduce((a, b) => a + b, 0);
        
        if (total > 0) {
            let startAngle = 0;
            const colors = {
                green: '#4CAF50',
                yellow: '#FFC107',
                red: '#F44336',
                blue: '#2196F3',
                purple: '#9C27B0'
            };
            
            const cx = wD / 2;
            const cy = hD / 2;
            const radius = Math.min(cx, cy) - 10;
            
            // Draw Slices
            Object.entries(distribution).forEach(([type, sec]) => {
                if (sec === 0) return;
                const sliceAngle = (sec / total) * 2 * Math.PI;
                
                ctxDist.beginPath();
                ctxDist.moveTo(cx, cy);
                ctxDist.arc(cx, cy, radius, startAngle, startAngle + sliceAngle);
                ctxDist.closePath();
                ctxDist.fillStyle = colors[type];
                ctxDist.fill();
                
                startAngle += sliceAngle;
            });
            
            // Draw Center Cutout (Donut)
            ctxDist.beginPath();
            ctxDist.arc(cx, cy, radius * 0.6, 0, 2 * Math.PI);
            ctxDist.fillStyle = '#1e1e1e'; // Match modal background
            ctxDist.fill();
        } else {
             ctxDist.fillStyle = '#666';
             ctxDist.font = "14px Arial";
             ctxDist.textAlign = "center";
             ctxDist.fillText("No Data", wD/2, hD/2);
        }

        // --- 3. Stoppage Breakdown Chart (Bar Chart) ---
        const ctxStop = document.getElementById('chart-stoppage').getContext('2d');
        const wS = ctxStop.canvas.width;
        const hS = ctxStop.canvas.height;
        ctxStop.clearRect(0, 0, wS, hS);

        // Filter and sort stoppages (Longest/Recent)
        const stoppages = cell.history.filter(e => 
            e.type !== 'green' && e.type !== 'connected' && e.type !== 'offline' && e.type !== 'note' && e.durationSec
        ).slice(0, 20).reverse(); // Last 20

        if (stoppages.length > 0) {
            const barWidth = Math.min(40, (wS / stoppages.length) - 5);
            const maxDur = Math.max(...stoppages.map(s => s.durationSec));
            
            stoppages.forEach((stop, i) => {
                const h = (stop.durationSec / maxDur) * (hS - 30);
                const x = i * (barWidth + 5) + 10;
                const y = hS - h - 5;
                
                // Color Logic
                let color = '#9C27B0'; // Default
                if (this.statusMap[stop.type]) {
                    const cls = this.statusMap[stop.type].class;
                    if (cls === 'status-red') color = '#F44336';
                    else if (cls === 'status-yellow') color = '#FFC107';
                    else if (cls === 'status-blue') color = '#2196F3';
                }

                ctxStop.fillStyle = color;
                ctxStop.fillRect(x, y, barWidth, h);
            });
        } else {
            ctxStop.fillStyle = '#666';
            ctxStop.font = "14px Arial";
            ctxStop.textAlign = "center";
            ctxStop.fillText("No Stoppages", wS/2, hS/2);
        }
    }
};

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    ManagerBoard.init();
});
