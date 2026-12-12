#!/usr/bin/env python3
"""Convert Work_Order_Dashboard_*.csv exports into the dashboard's canonical
15-column VALIDATION schema, split by month (LAST UPDATE = updatedOn).

Outputs: public/data/workorders-<mon>-<year>.csv (gitignored, real customer data).
Usage: python3 normalize-work-orders.py [path/to/file.csv ...]
       (defaults to ~/Downloads/Work_Order_Dashboard_*.csv)
"""
import csv, glob, os, re, sys
from pathlib import Path
from collections import defaultdict

ROOT = Path(__file__).parent
OUT = ROOT / 'public' / 'data'
CANON = ['JOB ORDER','RESULT','SUBSCRIBER','CUSTOMER ADDRESS','CUSTOMER CONTACT',
         'PLAN AMOUNT','AREA','TERRITORY','FACILITY','STATUS','DATE APPS GEN',
         'LAST UPDATE','AGENT CODE','AGENT NAME','CHANNEL']

def norm(s):
    return str(s or '').strip()

def map_status(raw):
    r = norm(raw).upper()
    if 'COMPLETED' in r or 'INSTALLED' in r or 'DONE' in r: return 'COMPLETED'
    if 'CANCEL' in r: return 'CANCELLED'
    if 'PENDING' in r or 'IN PROGRESS' in r or 'DISPATCH' in r: return 'PENDING'
    return norm(raw) or 'UNKNOWN'

def derive_result(status):
    s = norm(status).upper()
    return 'FOUND' if ('COMPLETED' in s or 'INSTALLED' in s or 'DONE' in s) else 'NOT FOUND'

def parse_dt(raw):
    """Parse MM-DD-YYYY HH:MM:SS or similar -> (month_key, dd/mm/yyyy)."""
    s = norm(raw)
    if not s: return ('', '')
    m = re.match(r'(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:\s+.*)?$', s)
    if m:
        a,b,y = int(m.group(1)), int(m.group(2)), m.group(3)
        # Work order exports are MM-DD-YYYY
        mm, dd = a, b
        if mm > 12 and dd <= 12: mm, dd = dd, mm
        key = f'{y}-{mm-1}'
        return (key, f'{dd:02d}/{mm:02d}/{y}')
    return ('', s)

MONTH_NAMES = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']

def month_label_from_key(key):
    if not key: return 'unknown'
    y, m0 = key.split('-')
    return f"{MONTH_NAMES[int(m0)]}-{y}"

def convert(path):
    buckets = defaultdict(list)
    with open(path, encoding='utf-8-sig', errors='replace', newline='') as f:
        for row in csv.DictReader(f):
            status = norm(row.get('status'))
            updated = norm(row.get('updatedOn')) or norm(row.get('createdOn'))
            key, last_update = parse_dt(updated)
            appt_key, appt_date = parse_dt(norm(row.get('appointment')) or norm(row.get('createdOn')))
            if not key:
                # fall back to appointment/created
                key, last_update = appt_key, appt_date
            if not key:
                key = 'unknown'
            sub = (norm(row.get('customerFirstName')) + ' ' + norm(row.get('customerLastName'))).strip()
            tech = (norm(row.get('technicianFirstName')) + ' ' + norm(row.get('technicianLastName'))).strip()
            buckets[key].append({
                'JOB ORDER': norm(row.get('orderActionId')) or norm(row.get('orderId')),
                'RESULT': derive_result(status),
                'SUBSCRIBER': sub,
                'CUSTOMER ADDRESS': '',
                'CUSTOMER CONTACT': '',
                'PLAN AMOUNT': norm(row.get('plan')),
                'AREA': norm(row.get('territory')),
                'TERRITORY': norm(row.get('territory')),
                'FACILITY': norm(row.get('facility')),
                'STATUS': map_status(status),
                'DATE APPS GEN': appt_date,
                'LAST UPDATE': last_update,
                'AGENT CODE': '',
                'AGENT NAME': tech or norm(row.get('contractor')),
                'CHANNEL': norm(row.get('contractor')),
            })
    return buckets

def main():
    paths = sys.argv[1:] or glob.glob(str(Path.home() / 'Downloads/Work_Order_Dashboard_*.csv'))
    if not paths:
        print('No Work_Order_Dashboard_*.csv files found'); return
    OUT.mkdir(parents=True, exist_ok=True)
    # Merge all inputs by month
    merged = defaultdict(list)
    for p in paths:
        print(f'Reading {os.path.basename(p)}...')
        for k, rows in convert(p).items():
            merged[k].extend(rows)
    for key, rows in sorted(merged.items()):
        label = month_label_from_key(key)
        out = OUT / f'workorders-{label}.csv'
        with open(out, 'w', newline='', encoding='utf-8') as f:
            w = csv.DictWriter(f, fieldnames=CANON)
            w.writeheader()
            w.writerows(rows)
        print(f'  ✓ {out.name} ({len(rows)} rows)')

if __name__ == '__main__':
    main()
