/**
 * storage.js
 * 
 * PURPOSE:
 * This module manages local client-side storage using IndexedDB.
 * It provides a persistent database for shifts and events, ensuring data isn't lost
 * if the browser is closed or refreshed (more robust than localStorage).
 * 
 * DATA STRUCTURE:
 * 1. Shifts Store: Tracks active and completed shifts (ID, start time, end time, status).
 * 2. Events Store: Tracks individual events (ID, shift ID, timestamp, type, notes).
 * 
 * USAGE:
 * - Initialize with `Storage.init()`.
 * - Use async methods to CRUD (Create, Read, Update, Delete) data.
 */

const DB_NAME = 'WeldGuardDB';
const DB_VERSION = 1;

const Storage = {
    db: null, // Reference to the open database connection

    /**
     * Opens the IndexedDB database.
     * Creates object stores and indexes if the version has changed.
     * @returns {Promise} Resolves when DB is ready
     */
    async init() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            // Handle connection errors
            request.onerror = (event) => {
                console.error("Database error: " + event.target.errorCode);
                reject(event.target.error);
            };

            // Connection successful
            request.onsuccess = (event) => {
                this.db = event.target.result;
                console.log("DB Initialized");
                resolve(this.db);
            };

            // Schema upgrade (run on first load or version change)
            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                
                // --- Store: Shifts ---
                if (!db.objectStoreNames.contains('shifts')) {
                    const shiftStore = db.createObjectStore('shifts', { keyPath: 'id' });
                    // Index for quick lookup of active shifts
                    shiftStore.createIndex('status', 'status', { unique: false });
                }

                // --- Store: Events ---
                if (!db.objectStoreNames.contains('events')) {
                    const eventStore = db.createObjectStore('events', { keyPath: 'id' });
                    // Index to group events by shift
                    eventStore.createIndex('shiftId', 'shiftId', { unique: false });
                    // Index to sort events by time
                    eventStore.createIndex('time', 'time', { unique: false });
                }
            };
        });
    },

    /**
     * Retrieves the currently active shift, if any.
     * @returns {Promise<Object|null>} The active shift object or undefined
     */
    async getActiveShift() {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['shifts'], 'readonly');
            const store = transaction.objectStore('shifts');
            const index = store.index('status');
            const request = index.get('active'); // Look for status='active'

            request.onsuccess = () => {
                resolve(request.result);
            };
            request.onerror = () => reject(request.error);
        });
    },

    /**
     * Creates a new active shift.
     * @returns {Promise<Object>} The new shift object
     */
    async startShift() {
        const shift = {
            id: new Date().toISOString(), // Use timestamp as unique ID
            startTime: Date.now(),
            status: 'active'
        };

        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['shifts'], 'readwrite');
            const store = transaction.objectStore('shifts');
            const request = store.add(shift);

            request.onsuccess = () => resolve(shift);
            request.onerror = () => reject(request.error);
        });
    },

    /**
     * Marks a specific shift as completed.
     * @param {string} shiftId - The ID of the shift to end
     * @returns {Promise<Object>} The updated shift object
     */
    async endShift(shiftId) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['shifts'], 'readwrite');
            const store = transaction.objectStore('shifts');
            
            // First retrieve the existing record
            const getRequest = store.get(shiftId);
            
            getRequest.onsuccess = () => {
                const shift = getRequest.result;
                if (shift) {
                    // Update fields
                    shift.status = 'completed';
                    shift.endTime = Date.now();
                    
                    // Save back to DB
                    const updateRequest = store.put(shift);
                    updateRequest.onsuccess = () => resolve(shift);
                    updateRequest.onerror = () => reject(updateRequest.error);
                } else {
                    reject("Shift not found");
                }
            };
            getRequest.onerror = () => reject(getRequest.error);
        });
    },

    /**
     * Logs a new event to the database.
     * @param {Object} eventData - Event details (type, shiftId, etc.)
     * @returns {Promise<Object>} The saved event object
     */
    async addEvent(eventData) {
        const event = {
            id: crypto.randomUUID(), // Generate unique ID
            ...eventData
        };

        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['events'], 'readwrite');
            const store = transaction.objectStore('events');
            const request = store.add(event);

            request.onsuccess = () => resolve(event);
            request.onerror = () => reject(request.error);
        });
    },

    /**
     * Retrieves all events associated with a specific shift.
     * @param {string} shiftId - The Shift ID
     * @returns {Promise<Array>} List of events sorted by time
     */
    async getEventsForShift(shiftId) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['events'], 'readonly');
            const store = transaction.objectStore('events');
            const index = store.index('shiftId');
            const request = index.getAll(shiftId);

            request.onsuccess = () => {
                // Sort results chronologically before returning
                const events = request.result.sort((a, b) => a.time - b.time);
                resolve(events);
            };
            request.onerror = () => reject(request.error);
        });
    }
};
