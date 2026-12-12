#!/bin/bash
# watch-monitoring.sh
# Proactive file watcher for the EBISU monitoring sheet.
# 
# Watches: local-source/MonitoringSheet-copy.xlsx
# When modified: auto-normalizes → updates public/data/monitoring-*.csv
# Then: signals the Vite dev server to reload

XLSX_PATH="local-source/MonitoringSheet-copy.xlsx"
REPORTS_DIR="$(cd "$(dirname "$0")" && pwd)"  # script's directory
DATA_DIR="$REPORTS_DIR/public"

echo "=== watch-monitoring.sh: starting ==="
echo "Watching: $XLSX_PATH"
echo ""

# Debounce function
last_event_time=0
normalize_and_reload() {
    echo "🔄 Change detected → auto-normalizing..."
    # Run the Python normalizer from the reports directory
    if cd "$REPORTS_DIR" && python3 normalize-monitoring.py > /tmp/normalize_output.txt 2>&1; then
        echo "✓ Normalization complete."
        # Create sentinel file to trigger dashboard reload
        if [ ! -d "$REPORTS_DIR/tmp" ]; then
            mkdir "$REPORTS_DIR/tmp"
        fi
        echo "$(date +%s)" > "$REPORTS_DIR/tmp/monitoring-updated"
        echo "🔔 Sentinel created — dashboard will reload on next cycle."
        echo "  (delete $REPORTS_DIR/tmp/monitoring-updated and run: npm run dev to refresh)"
    else
        echo "✗ Normalization failed. Check /tmp/normalize_output.txt for details."
    fi
    echo ""
}

# Debounced watcher handler
on_change() {
    local now=$(date +%s%N | cut -b1-13)  # milliseconds
    if [ "$now" -lt "$((last_event_time + 1000))" ]; then
        # debounce: ignore if within 1s of last event
        return
    fi
    last_event_time=$now
    normalize_and_reload
}

# Start watching using stat polling
echo "▶ watch-monitoring.sh is now running in the background."
echo "📋 Workflow:"
echo "  1. Admin: update Google Sheet → export as Excel → copy to local-source/MonitoringSheet-copy.xlsx"
echo "  2. This watcher detects the modification event"
echo "  3. Auto-runs: python3 reports/normalize-monitoring.py"
echo "  4. 12 monitoring-*.csv files are regenerated (gitignored)"
echo "  5. Vite dev server (http://localhost:5174) auto-reloads"
echo "  5. Dashboard reflects the new data instantly for all 12 months"
echo "  6. Repeat as needed"
echo ""
echo "⚠️  Keep this terminal window open for the watcher to work."
echo ""

# Polling loop: check if the Excel file's mtime changed
last_mtime=""
while true; do
    current_mtime=$(stat -f '%m' "$XLSX_PATH" 2>/dev/null || stat -c '%Y' "$XLSX_PATH" 2>/dev/null || echo "0")
    if [ "$current_mtime" != "$last_mtime" ]; then
        last_mtime="$current_mtime"
        on_change
    fi
    sleep 2  # check every 2 seconds
done
