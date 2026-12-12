#!/usr/bin/env python3
"""
normalize-monitoring.py

Reads the admin monitoring sheet (Excel copy in local-source/), extracts
JAN–DEC 2026 tabs, normalizes varying column schemas to the canonical format,
and outputs one CSV per month → public/data/monitoring-{month}.csv (gitignored).

The dashboard auto-ingests these like any validation feed (keyed by LAST UPDATE).

Usage: python3 normalize-monitoring.py
"""

import re
import sys
import csv
from pathlib import Path
from openpyxl import load_workbook

# Values Python/openpyxl can emit for an empty cell — never usable as data.
_EMPTY_TOKENS = ('', 'None', 'nan', 'NaT')

# Any shape of date the reports app can parse: 2026-01-02, 02/01/2026, 2/1/26.
_DATE_RE = re.compile(r'(?:\d{4}[-/]\d{1,2}[-/]\d{1,2})|(?:\d{1,2}[-/]\d{1,2}[-/]\d{2,4})')


def looks_like_date(raw):
    """True only when the cell is actually a date — junk ('complete', URLs,
    order numbers) must fall back to the tab month instead of poisoning
    Column L, which is what buckets rows into months."""
    return bool(raw) and bool(_DATE_RE.search(raw))

# --- Paths ---
SCRIPT_DIR = Path(__file__).parent
SOURCE_PATH = SCRIPT_DIR / 'local-source' / 'MonitoringSheet-copy.xlsx'
OUTPUT_DIR = SCRIPT_DIR / 'public' / 'data'

# --- Month tabs to process ---
MONTHS = [
    'JAN.2026', 'FEB. 2026', 'MAR.2026', 'APR 2026', 'MAY 2026', 'JUNE 2026',
    'JULY 2026', 'AUGUST 2026', 'SEPTEMBER 2026', 'OCTOBER 2026', 'NOVEMBER 2026', 'DECEMBER 2026'
]

# --- Column mapping heuristics ---
def guess_mapping(headers):
    """Map source headers to canonical column names."""
    lower = [str(h or '').strip().lower().replace(' ', '').replace('_', '').replace('-', '') for h in headers]
    
    def find_col(keywords):
        for kw in keywords:
            if kw in lower:
                return headers[lower.index(kw)]
        return None
    
    mapping = {}
    mapping['job_order'] = find_col(['ordernumber', 'jobordernumber', 'joborder']) or 'ORDER NUMBER'
    mapping['status'] = find_col(['status']) or 'STATUS'
    mapping['agent'] = find_col(['agent', 'agentname']) or 'AGENT'
    mapping['sales_code'] = find_col(['salescode', 'code']) or 'SALES CODE'
    mapping['product'] = find_col(['product']) or 'PRODUCT'
    mapping['plan'] = find_col(['plan']) or 'PLAN'
    mapping['com_status'] = find_col(['comstatus', 'payoutstatus', 'payout']) or 'COM STATUS'
    mapping['technician'] = find_col(['technician', 'teams', 'fsmuser']) or 'TECHNICIAN'
    mapping['cluster'] = find_col(['cluster']) or 'CLUSTER'
    mapping['town'] = find_col(['town']) or 'TOWN'
    mapping['brgy'] = find_col(['brgy']) or 'BRGY'
    mapping['address'] = find_col(['address', 'adddress']) or 'ADDRESS'
    mapping['contact'] = find_col(['contactnumber', 'ctc', 'contact#', 'contact']) or 'CONTACT NUMBER'
    mapping['subscriber'] = find_col(['subscribername', 'subsname']) or 'SUBSCRIBER NAME'
    mapping['date_apps_gen'] = find_col(['appointmentdate', 'dategenerated']) or 'DATE GENERATED'
    mapping['facility'] = find_col(['facility']) or 'FACILITY'
    mapping['ng1_status'] = find_col(['ng1status', 'ng1responses']) or 'NG1 STATUS'
    
    return mapping

def derive_result(status, com_status):
    """Heuristic: INSTALLED/DONE => FOUND; else NOT FOUND."""
    s = str(status).upper()
    c = str(com_status).upper()
    if 'INSTALLED' in s or 'DONE' in s or 'DONE' in c:
        return 'FOUND'
    return 'NOT FOUND'

def map_status(raw):
    """Map raw status to dashboard-friendly values."""
    r = str(raw).upper()
    if 'INSTALLED' in r or 'DONE' in r:
        return 'COMPLETED'
    if 'PENDING' in r:
        return 'PENDING'
    if 'CANCELLED' in r:
        return 'CANCELLED'
    return raw or 'UNKNOWN'

def normalize_row(row_dict, mapping, fallback_month):
    """Convert one source row to canonical schema."""
    def get_val(canonical_key):
        src_col = mapping.get(canonical_key, '')
        value = row_dict.get(src_col, '')
        if value is None:
            return ''
        text = str(value).strip()
        return '' if text in _EMPTY_TOKENS else text

    status = get_val('status')
    com_status = get_val('com_status')
    # Each monitoring tab IS one calendar month (JAN.2026 … DECEMBER 2026), so
    # LAST UPDATE must carry that tab's month. Real source dates were unreliable
    # (empty / junk / neighbouring months) and caused rows to spill into other
    # months and overwrite full months in the dashboard's month-keyed store.
    # Keep the source date in DATE APPS GEN, but bucket strictly by tab month.
    last_update = fallback_month
    
    return {
        'JOB ORDER': get_val('job_order'),
        'RESULT': derive_result(status, com_status),
        'SUBSCRIBER': get_val('subscriber'),
        'CUSTOMER ADDRESS': get_val('address'),
        'CUSTOMER CONTACT': get_val('contact'),
        'PLAN AMOUNT': get_val('plan'),  # actual plan name from your sheet
        'AREA': '',  # not in monitoring sheet; blank for now
        'TERRITORY': get_val('town') or get_val('cluster'),
        'FACILITY': get_val('facility'),
        'STATUS': map_status(status),
        'DATE APPS GEN': get_val('date_apps_gen'),
        'LAST UPDATE': last_update,  # fallback to month midpoint when no date
        'AGENT CODE': get_val('sales_code'),
        'AGENT NAME': get_val('agent'),
        'CHANNEL': get_val('cluster')  # treating CLUSTER as channel proxy
    }

# Map month-name tokens to numbers for building a fallback date.
_MONTH_TOKENS = {
    'JAN': 1, 'FEB': 2, 'MAR': 3, 'APR': 4, 'MAY': 5, 'JUN': 6,
    'JUL': 7, 'AUG': 8, 'SEP': 9, 'SEPT': 9, 'OCT': 10, 'NOV': 11, 'DEC': 12,
}

def fallback_month_for(month_name):
    """Derive a mid-month date from the tab name (e.g. 'DECEMBER 2026' -> 15/12/2026).

    Used as LAST UPDATE when the source sheet carries no usable date column,
    so the dashboard can still bucket the rows by month instead of dropping them.
    """
    m = re.match(r'([A-Za-z]+)[\s.]*?(\d{4})', str(month_name).strip())
    if not m:
        return ''
    token = m.group(1)[:4].upper()
    num = _MONTH_TOKENS.get(token) or _MONTH_TOKENS.get(token[:3])
    year = m.group(2)
    if not num:
        return ''
    # 15th of the month, formatted DD/MM/YYYY (what the reports app parses).
    return f'15/{num:02d}/{year}'

def process_sheet(ws, month_name):
    """Extract and normalize rows from a worksheet."""
    rows = list(ws.iter_rows(values_only=True))
    if len(rows) < 2:
        return None, f"no data"

    # Header row (row 1)
    headers = [str(c or '').strip() for c in rows[0]]
    if not any(headers):
        return None, f"empty headers"

    # Guess column mapping
    mapping = guess_mapping(headers)
    fallback = fallback_month_for(month_name)
    
    # Canonical headers
    canonical = [
        'JOB ORDER', 'RESULT', 'SUBSCRIBER', 'CUSTOMER ADDRESS', 'CUSTOMER CONTACT',
        'PLAN AMOUNT', 'AREA', 'TERRITORY', 'FACILITY', 'STATUS', 'DATE APPS GEN',
        'LAST UPDATE', 'AGENT CODE', 'AGENT NAME', 'CHANNEL'
    ]
    
    output_rows = [canonical]
    data_rows = 0
    
    for row in rows[1:]:
        # Skip empty rows
        if not any(str(c or '').strip() for c in row):
            continue
        
        # Build row dict
        row_dict = {headers[i]: row[i] for i in range(min(len(headers), len(row)))}
        
        # Normalize
        norm = normalize_row(row_dict, mapping, fallback)
        output_rows.append([norm[k] for k in canonical])
        data_rows += 1
    
    return output_rows, f"{data_rows} rows"

def main():
    print('=== normalize-monitoring.py ===')
    print(f'Source: {SOURCE_PATH}')
    print(f'Output: {OUTPUT_DIR}')
    
    if not SOURCE_PATH.exists():
        print(f'ERROR: {SOURCE_PATH} not found')
        sys.exit(1)
    
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    
    # Load workbook
    print('\nLoading workbook...')
    wb = load_workbook(SOURCE_PATH, read_only=True, data_only=True)
    
    for month_name in MONTHS:
        if month_name not in wb.sheetnames:
            print(f'SKIP {month_name} (tab not found)')
            continue
        
        ws = wb[month_name]
        output_rows, msg = process_sheet(ws, month_name)
        
        if output_rows is None:
            print(f'SKIP {month_name} ({msg})')
            continue
        
        # Write CSV
        slug = month_name.replace('.', '-').replace(' ', '-').lower()
        out_path = OUTPUT_DIR / f'monitoring-{slug}.csv'
        
        with open(out_path, 'w', newline='', encoding='utf-8') as f:
            writer = csv.writer(f)
            writer.writerows(output_rows)
        
        print(f'✓ {month_name} → monitoring-{slug}.csv ({msg})')
    
    wb.close()
    print('\n✓ Done. Upload these CSVs via the dashboard UI or restart dev server.')

if __name__ == '__main__':
    main()
