/**
 * timeline.js
 * 
 * PURPOSE:
 * This module manages the display of the Event Timeline in the UI.
 * It renders a list of past events (start/stop times, durations, types) so the
 * operator can see a history of their shift activity.
 * 
 * CORE RESPONSIBILITIES:
 * 1. Rendering individual event cards with appropriate styling and icons.
 * 2. Formatting timestamps and durations into human-readable strings.
 * 3. Handling the "Empty State" when no events exist.
 * 
 * USAGE:
 * - Used by app.js to update the UI when events occur or are loaded from storage.
 */

const Timeline = {
    // Reference to the DOM container for timeline items
    container: document.getElementById('timeline-container'),

    /**
     * Clears all timeline items from the display.
     */
    clear() {
        if (this.container) {
            this.container.innerHTML = '';
        }
    },

    /**
     * Renders a single event object into the timeline.
     * New events are prepended to the top of the list.
     * 
     * @param {Object} event - The event data { type, startTime, endTime, durationSec, note }
     */
    renderEvent(event) {
        if (!this.container) return;

        // Remove placeholder text if it exists
        const emptyState = this.container.querySelector('.empty-state');
        if (emptyState) {
            emptyState.remove();
        }

        // Create the event card element
        const el = document.createElement('div');
        // Add CSS class based on event type (e.g., 'timeline-item type-red')
        el.className = `timeline-item type-${this.formatTypeClass(event.type)}`;
        
        // --- Icon Mapping ---
        const icons = {
            'emergency': '🔴',
            'red': '🔴',
            'issue': '🟡',
            'yellow': '🟡',
            'bathroom': '🔵',
            'blue': '🔵',
            'break': '🟣',
            'purple': '🟣',
            'note': '📝',
            'green': '🟢',
            'working': '🟢'
        };
        const icon = icons[this.formatTypeClass(event.type)] || '⚪';

        // --- Time Formatting ---
        // Format: "10:30 AM" or "10:30 AM → 10:45 AM"
        const startTime = new Date(event.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        let timeStr = startTime;
        let durationStr = '';

        if (event.endTime) {
            const endTime = new Date(event.endTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            timeStr = `${startTime} → ${endTime}`;
            
            // Calculate duration string (e.g., "(15m 30s)")
            if (event.durationSec !== null && event.durationSec !== undefined) {
                const m = Math.floor(event.durationSec / 60);
                const s = event.durationSec % 60;
                
                durationStr = `(${m}m ${s}s)`;
                
                // Adjust format for very short or very long durations
                if (m === 0) durationStr = `(${s}s)`;
                if (m > 60) {
                    const h = Math.floor(m / 60);
                    const remM = m % 60;
                    durationStr = `(${h}h ${remM}m)`;
                }
            }
        }

        // --- Construct HTML ---
        el.innerHTML = `
            <div class="item-header">
                <span class="item-icon">${icon}</span>
                <span class="item-type">${this.formatTypeDisplay(event.type)}</span>
            </div>
            <div class="item-meta">
                <span class="item-time">${timeStr}</span>
                <span class="item-duration">${durationStr}</span>
            </div>
            ${event.note ? `<div class="item-note">${event.note}</div>` : ''}
        `;

        // Prepend to show newest at the top
        this.container.prepend(el);
    },

    /**
     * Renders a full list of events at once.
     * Useful when loading a shift from history.
     * 
     * @param {Array} events - List of event objects
     */
    renderAll(events) {
        this.clear();
        
        if (!events || events.length === 0) {
            this.showEmptyState();
            return;
        }
        
        // Iterate and render each event. 
        // Note: If events are sorted chronologically (oldest -> newest), 
        // calling renderEvent() (which uses prepend) results in Newest -> Oldest visual order.
        events.forEach(event => this.renderEvent(event));
    },

    /**
     * Displays a friendly message when the timeline is empty.
     */
    showEmptyState() {
        if (this.container) {
            this.container.innerHTML = `
                <div class="empty-state" style="padding: 20px; color: #666; font-style: italic;">
                    <p>Start shift to begin logging</p>
                </div>
            `;
        }
    },

    /**
     * Helper: Normalizes event type strings to CSS class names.
     * e.g., "Emergency Stop" -> "emergency-stop"
     */
    formatTypeClass(type) {
        if (!type) return 'unknown';
        return type.toLowerCase().replace(/\s+/g, '-');
    },

    /**
     * Helper: Maps internal event codes to user-friendly display labels.
     */
    formatTypeDisplay(type) {
        if (!type) return 'UNKNOWN';
        
        const labels = {
            'red': 'EMERGENCY',
            'yellow': 'ISSUE',
            'blue': 'BATHROOM',
            'purple': 'BREAK',
            'green': 'WORKING',
            'note': 'NOTE'
        };
        
        // Return mapped label or fallback to uppercase type
        return labels[type] || type.replace('-', ' ').toUpperCase();
    }
};
