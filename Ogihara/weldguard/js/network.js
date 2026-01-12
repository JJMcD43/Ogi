/**
 * network.js (Formerly p2p.js)
 * 
 * PURPOSE:
 * Handles robust WebSocket communication between the client (Operator/Manager)
 * and the central Python server.
 * 
 * FEATURES:
 * - Automatic Reconnection (with exponential backoff)
 * - Message Queueing (offline support)
 * - Event-based architecture (subscribers)
 * - Singleton instance attached to window.Network
 */

const Network = {
    socket: null,
    isConnected: false,
    reconnectAttempts: 0,
    maxReconnectDelay: 30000, // Max wait 30 seconds
    baseReconnectDelay: 1000, // Start with 1 second
    callbacks: [],
    messageQueue: [],
    
    // Dynamic Server URL (Current Host)
    serverUrl: (window.location.protocol === 'https:' ? 'wss://' : 'ws://') + window.location.host,

    /**
     * Initialize the network layer.
     */
    init() {
        console.log("Network: Initializing...");
        this.connect();
    },

    /**
     * Establish WebSocket connection.
     */
    connect() {
        if (this.socket && (this.socket.readyState === WebSocket.CONNECTING || this.socket.readyState === WebSocket.OPEN)) {
            return; // Already connecting or connected
        }

        const url = this.serverUrl;
        console.log(`Network: Connecting to ${url} (Attempt ${this.reconnectAttempts + 1})`);
        
        try {
            this.socket = new WebSocket(url);
        } catch (e) {
            console.error("Network: Connection failed synchronously", e);
            this.handleDisconnect();
            return;
        }

        // --- Event Handlers ---

        this.socket.onopen = () => {
            console.log("Network: Connected!");
            this.isConnected = true;
            this.reconnectAttempts = 0; // Reset backoff
            
            // Notify app
            this.notifyListeners('connected', { type: 'lan' });
            
            // Send queued messages
            this.flushQueue();
        };

        this.socket.onclose = (event) => {
            console.log(`Network: Disconnected (Code: ${event.code})`);
            this.handleDisconnect();
        };

        this.socket.onerror = (err) => {
            console.error("Network: Socket Error", err);
            // onerror is usually followed by onclose
        };

        this.socket.onmessage = (event) => {
            try {
                // Heartbeat / Ping logic if we were sending raw strings
                if (event.data === 'ping') {
                    // ignore or pong
                    return;
                }
                
                const data = JSON.parse(event.data);
                this.notifyListeners('message', data);
            } catch (e) {
                console.warn("Network: Received non-JSON message", event.data);
            }
        };
    },
    
    /**
     * Handle disconnection and schedule retry.
     */
    handleDisconnect() {
        if (this.isConnected) {
            this.isConnected = false;
            this.notifyListeners('disconnected');
        }

        // Exponential Backoff with Jitter
        const delay = Math.min(
            this.baseReconnectDelay * Math.pow(1.5, this.reconnectAttempts),
            this.maxReconnectDelay
        );
        
        // Add slight jitter to prevent thundering herd (if many clients)
        const jitter = Math.random() * 500; 
        
        console.log(`Network: Retrying in ${(delay + jitter).toFixed(0)}ms...`);
        
        setTimeout(() => {
            this.reconnectAttempts++;
            this.connect();
        }, delay + jitter);
    },

    /**
     * Send data to server.
     * @param {Object} data 
     */
    broadcast(data) {
        if (this.isConnected && this.socket.readyState === WebSocket.OPEN) {
            try {
                this.socket.send(JSON.stringify(data));
            } catch (e) {
                console.error("Network: Send failed", e);
                this.queueMessage(data);
            }
        } else {
            this.queueMessage(data);
        }
    },

    /**
     * Queue message for later delivery.
     */
    queueMessage(data) {
        console.warn("Network: Offline. Message queued.");
        if (this.messageQueue.length < 500) { // Limit queue
            this.messageQueue.push(data);
        }
    },

    /**
     * Send all queued messages.
     */
    flushQueue() {
        if (this.messageQueue.length === 0) return;
        
        console.log(`Network: Flushing ${this.messageQueue.length} messages`);
        const tempQueue = [...this.messageQueue];
        this.messageQueue = []; // Clear immediately to prevent loops if send fails
        
        tempQueue.forEach(data => {
            this.broadcast(data);
        });
    },

    /**
     * Subscribe to events.
     * @param {string} event - 'connected', 'disconnected', 'message'
     * @param {Function} callback 
     */
    on(event, callback) {
        this.callbacks.push({ event, callback });
    },

    notifyListeners(event, data = null) {
        this.callbacks.forEach(cb => {
            if (cb.event === event) {
                try {
                    cb.callback(data);
                } catch (e) {
                    console.error(`Network: Error in listener for ${event}`, e);
                }
            }
        });
    }
};

// Expose globally
window.Network = Network;

// Auto-init on load
document.addEventListener('DOMContentLoaded', () => {
    Network.init();
});
