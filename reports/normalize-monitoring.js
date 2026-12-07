#!/usr/bin/env node
/**
 * normalize-monitoring.js
 * 
 * Reads the admin monitoring sheet (Excel copy in local-source/), extracts
 * JAN–DEC 2026 tabs, normalizes varying column schemas to the canonical format,
 * and outputs one CSV per month → public/data/monitoring-{month}.csv (gitignored).
 * 
 * The dashboard auto-ingests these like any validation feed (keyed by LAST UPDATE).
 * 
 * Usage: node normalize-monitoring.js
 */

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SOURCE_PATH = join(__dirname, 'local-source/MonitoringSheet-copy.xlsx');
const OUTPUT_DIR = join(__dirname, 'public/data');

// --- Excel parsing (minimal, no external deps) ---
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip'); // built-in in many node envs; fallback install if missing

function parseExcel(path) {
  const zip = new AdmZip(path);
  const ns = { m: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main' };
  
  // shared strings
  const sst = [];
  const sstXml = zip.readAsText('xl/sharedStrings.xml');
  if (sstXml) {
    const matches = sstXml.matchAll(/<t[^>]*>([^<]*)<\/t>/g);
    for (const m of matches) sst.push(m[1]);
  }
  
  // workbook: sheet names -> rId -> target
  const wbXml = zip.readAsText('xl/workbook.xml');
  const relsXml = zip.readAsText('xl/_rels/workbook.xml.rels');
  const ridMap = {};
  for (const m of relsXml.matchAll(/Id="(rId\d+)"[^>]*Target="([^"]+)"/g)) {
    ridMap[m[1]] = m[2];
  }
  const sheets = [];
  for (const m of wbXml.matchAll(/name="([^"]+)"[^>]*sheetId="(\d+)"[^>]*r:id="(rId\d+)"/g)) {
    const [, name, sid, rid] = m;
    const target = ridMap[rid];
    sheets.push({ name, sheetId: sid, path: 'xl/' + target });
  }
  
  function cellValue(cell) {
    const tMatch = cell.match(/t="([^"]*)"/);
    const vMatch = cell.match(/<v[^>]*>([^<]*)<\/v>/);
    if (!vMatch) return '';
    const val = vMatch[1];
    if (tMatch && tMatch[1] === 's') {
      try { return sst[parseInt(val, 10)] || val; } catch { return val; }
    }
    return val;
  }
  
  function parseSheet(path) {
    const xml = zip.readAsText(path.replace('xl/', ''));
    if (!xml) return [];
    const rows = [];
    for (const rowMatch of xml.matchAll(/<row[^>]*r="(\d+)"[^>]*>(.*?)<\/row>/gs)) {
      const rnum = parseInt(rowMatch[1], 10);
      const rowData = [];
      for (const cellMatch of rowMatch[2].matchAll(/<c[^>]*r="([A-Z]+)\d+"[^>]*>(.*?)<\/c>/gs)) {
        const col = cellMatch[1];
        const cellXml = cellMatch[2];
        const val = cellValue(cellXml);
        // map col letter to index
        let colIdx = 0;
        for (let i = 0; i < col.length; i++) {
          colIdx = colIdx * 26 + (col.charCodeAt(i) - 65 + 1);
        }
        while (rowData.length < colIdx) rowData.push('');
        rowData[colIdx - 1] = val;
      }
      rows[rnum - 1] = rowData;
    }
    return rows.filter(Boolean);
  }
  
  return { sheets, parseSheet };
}

// --- Column mapping per month (what we found earlier) ---
const MONTH_MAPPINGS = {
  'JAN.2026': {
    job_order: 'JOB ORDER NUMBER',
    status: 'STATUS',
    agent: 'AGENT',
    sales_code: 'SALES CODE',
    product: 'PRODUCT',
    plan: 'PLAN',
    payout_status: 'PAYOUT STATUS',
    technician: 'TECHNICIAN',
    contact: 'CONTACT #',
    address: 'ADDRESS',
    town: 'TOWN',
    brgy: 'BRGY',
    cluster: 'CLUSTER',
    date_apps_gen: 'APPOINTMENT DATE',
    subscriber: 'SUBS NAME'
  },
  'FEB. 2026': {
    job_order: 'ORDER NUMBER',
    status: 'STATUS',
    agent: 'AGENT',
    sales_code: 'CODE',
    product: 'PRODUCT',
    plan: 'PLAN',
    com_status: 'COM STATUS',
    technician: 'TECHNICIAN',
    town: 'TOWN',
    brgy: 'BRGY',
    cluster: 'CLUSTER',
    date_apps_gen: 'APPOINTMENT DATE',
    subscriber: 'SUBS NAME'
  },
  // MAR–DEC similar patterns; using ORDER NUMBER, COM STATUS, etc.
  // Add explicit mappings for each; for now use a fallback heuristic
};

// Fallback: guess column mapping by header names
function guessMapping(headers) {
  const mapping = {};
  const lower = headers.map(h => String(h || '').trim().toLowerCase().replace(/[\s_-]+/g, ''));
  
  const findCol = (keywords) => {
    for (const kw of keywords) {
      const idx = lower.indexOf(kw);
      if (idx !== -1) return headers[idx];
    }
    return null;
  };
  
  mapping.job_order = findCol(['ordernumber', 'jobordernumber', 'joborder']) || 'ORDER NUMBER';
  mapping.status = findCol(['status']) || 'STATUS';
  mapping.agent = findCol(['agent', 'agentname']) || 'AGENT';
  mapping.sales_code = findCol(['salescode', 'code']) || 'SALES CODE';
  mapping.product = findCol(['product']) || 'PRODUCT';
  mapping.plan = findCol(['plan']) || 'PLAN';
  mapping.com_status = findCol(['comstatus', 'payoutstatus', 'payout']) || 'COM STATUS';
  mapping.technician = findCol(['technician', 'teams', 'fsmuser']) || 'TECHNICIAN';
  mapping.cluster = findCol(['cluster']) || 'CLUSTER';
  mapping.town = findCol(['town']) || 'TOWN';
  mapping.brgy = findCol(['brgy']) || 'BRGY';
  mapping.address = findCol(['address', 'adddress']) || 'ADDRESS';
  mapping.contact = findCol(['contactnumber', 'ctc', 'contact']) || 'CONTACT NUMBER';
  mapping.subscriber = findCol(['subscribername', 'subsname']) || 'SUBSCRIBER NAME';
  mapping.date_apps_gen = findCol(['appointmentdate', 'dategenerated']) || 'DATE GENERATED';
  mapping.facility = findCol(['facility']) || 'FACILITY';
  mapping.ng1_status = findCol(['ng1status', 'ng1responses']) || 'NG1 STATUS';
  
  return mapping;
}

function normalizeRow(row, headers, mapping) {
  const getVal = (canonicalKey) => {
    const srcCol = mapping[canonicalKey];
    if (!srcCol) return '';
    const idx = headers.indexOf(srcCol);
    return idx === -1 ? '' : String(row[idx] || '').trim();
  };
  
  // Canonical schema (matches what the EBISU Sales Report expects)
  return {
    'JOB ORDER': getVal('job_order'),
    'RESULT': deriveResult(getVal('status'), getVal('com_status')),
    'SUBSCRIBER': getVal('subscriber'),
    'CUSTOMER ADDRESS': getVal('address'),
    'CUSTOMER CONTACT': getVal('contact'),
    'PLAN AMOUNT': getVal('plan'), // actual plan name, not amount (from your sheet)
    'AREA': '', // not in monitoring sheet; leave blank (or derive from CLUSTER if mapping exists)
    'TERRITORY': getVal('town') || getVal('cluster'),
    'FACILITY': getVal('facility'),
    'STATUS': mapStatus(getVal('status')),
    'DATE APPS GEN': getVal('date_apps_gen'),
    'LAST UPDATE': getVal('date_apps_gen'), // FALLBACK: use same as APPS GEN if no real LAST UPDATE
    'AGENT CODE': getVal('sales_code'),
    'AGENT NAME': getVal('agent'),
    'CHANNEL': getVal('cluster') // treating CLUSTER as channel proxy
  };
}

function deriveResult(status, comStatus) {
  // Heuristic: INSTALLED + DONE PAYOUT => FOUND; else NOT FOUND
  const s = status.toUpperCase();
  const c = comStatus.toUpperCase();
  if (s.includes('INSTALLED') || s.includes('DONE')) return 'FOUND';
  if (c.includes('DONE')) return 'FOUND';
  return 'NOT FOUND';
}

function mapStatus(raw) {
  const r = raw.toUpperCase();
  if (r.includes('INSTALLED')) return 'COMPLETED';
  if (r.includes('DONE')) return 'COMPLETED';
  if (r.includes('PENDING')) return 'PENDING';
  if (r.includes('CANCELLED')) return 'CANCELLED';
  return raw || 'UNKNOWN';
}

function normalizeCsv(rows, mapping) {
  if (!rows || rows.length < 2) return '';
  const headers = rows[0];
  const dataRows = rows.slice(1);
  
  const canonical = [
    'JOB ORDER', 'RESULT', 'SUBSCRIBER', 'CUSTOMER ADDRESS', 'CUSTOMER CONTACT',
    'PLAN AMOUNT', 'AREA', 'TERRITORY', 'FACILITY', 'STATUS', 'DATE APPS GEN',
    'LAST UPDATE', 'AGENT CODE', 'AGENT NAME', 'CHANNEL'
  ];
  
  const lines = [canonical.join(',')];
  for (const row of dataRows) {
    // skip empty rows
    if (!row.some(c => String(c || '').trim())) continue;
    const norm = normalizeRow(row, headers, mapping);
    const vals = canonical.map(k => {
      const v = norm[k] || '';
      // CSV escape: quote if contains comma/quote/newline
      return /[,"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    });
    lines.push(vals.join(','));
  }
  return lines.join('\n');
}

// --- Main ---
const MONTHS = [
  'JAN.2026', 'FEB. 2026', 'MAR.2026', 'APR 2026', 'MAY 2026', 'JUNE 2026',
  'JULY 2026', 'AUGUST 2026', 'SEPTEMBER 2026', 'OCTOBER 2026', 'NOVEMBER 2026', 'DECEMBER 2026'
];

console.log('=== normalize-monitoring.js ===');
console.log('Source:', SOURCE_PATH);
console.log('Output:', OUTPUT_DIR);

const { sheets, parseSheet } = parseExcel(SOURCE_PATH);

for (const monthName of MONTHS) {
  const sheetMeta = sheets.find(s => s.name === monthName);
  if (!sheetMeta) {
    console.log(`SKIP ${monthName} (tab not found)`);
    continue;
  }
  
  const rows = parseSheet(sheetMeta.path);
  if (rows.length < 2) {
    console.log(`SKIP ${monthName} (no data)`);
    continue;
  }
  
  const headers = rows[0];
  const mapping = MONTH_MAPPINGS[monthName] || guessMapping(headers);
  const csv = normalizeCsv(rows, mapping);
  
  const slug = monthName.replace(/[.\s]+/g, '-').toLowerCase();
  const outPath = join(OUTPUT_DIR, `monitoring-${slug}.csv`);
  writeFileSync(outPath, csv, 'utf8');
  
  console.log(`✓ ${monthName} → monitoring-${slug}.csv (${rows.length - 1} rows)`);
}

console.log('\n✓ Done. Feed these CSVs into the dashboard (or upload via UI).');
