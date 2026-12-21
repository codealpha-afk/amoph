/** AMO Philippines: read-only backend. Nothing here writes to the spreadsheet. */
const SHEET_ID = 'PASTE_SPREADSHEET_ID';
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('AMO Philippines Membership and Dues')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// The only function the browser can use. Names ending in _ are private.
function getData() {
  const email = Session.getActiveUser().getEmail().toLowerCase();
  if (!email) throw new Error('Sign in with an authorized Google Account.');
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const user = rows_(ss, 'AUTHORIZED USERS').find(u => u['Google Email'].toLowerCase() === email);
  if (!user || user['Access Status'].toLowerCase() !== 'active') throw new Error('Access denied for ' + email);
  const role = user['Role'];
  if (!['Administrator','Treasurer','Secretariat','Member'].includes(role)) throw new Error('Unknown role.');

  const cfg = {};
  rows_(ss, 'SYSTEM SETTINGS').forEach(r => cfg[r['Setting']] = r['Value']);
  const monthly = num_(cfg['Standard Monthly Dues']);
  const annual = num_(cfg['Annual Dues']) || monthly * 12;
  const start = String(cfg['Dues Start'] || ''); // YYYY-MM
  if (!monthly || !/^\d{4}-\d{2}$/.test(start)) throw new Error('Check Standard Monthly Dues and Dues Start (YYYY-MM).');

  let members = rows_(ss, 'MEMBER PROFILE').filter(m => m['Member ID']);
  let pays = rows_(ss, 'PAYMENT RECORDS').filter(p => p['Payment ID'] || p['Amount']);
  const dues = rows_(ss, 'MONTHLY DUES');
  const issues = [];
  duplicates_(members, 'Member ID', issues);
  duplicates_(pays, 'Payment ID', issues);

  if (role === 'Member') { // own record only
    const own = members.filter(m => m['Full Name'] === user['Full Name']);
    if (own.length !== 1) throw new Error('No single member record matches your name.');
    members = own;
    pays = pays.filter(p => p['Member ID'] === own[0]['Member ID']);
  }

  const now = new Date();
  const today = Utilities.formatDate(now, 'Asia/Manila', 'yyyy-MM');
  const thisYear = +today.slice(0, 4);
  const years = [];
  const maxYear = Math.max(thisYear, ...pays.map(p => +p['Payment Year'] || 0));
  for (let y = +start.slice(0, 4); y <= maxYear; y++) years.push(y);

  const ids = new Set(members.map(m => m['Member ID']));
  pays.forEach(p => { if (!ids.has(p['Member ID'])) issues.push('Payment ' + p['Payment ID'] + ': unknown Member ID'); });

  members.forEach(m => {
    const mine = pays.filter(p => p['Member ID'] === m['Member ID'])
      .sort((a, b) => a['Payment Date'].localeCompare(b['Payment Date']));
    const paid = {};
    mine.forEach(p => allocate_(p, paid, monthly, annual, issues));
    m.months = {};
    m.outstanding = 0;
    years.forEach(y => {
      const row = dues.find(d => d['Member ID'] === m['Member ID'] && +d['Year'] === y) || {};
      m.months[y] = MONTHS.map((name, i) => {
        const key = y + '-' + String(i + 1).padStart(2, '0');
        const got = paid[key] || { amt: 0, full: false };
        const na = key < start || /^(n\/a|not applicable)$/i.test(row[name] || '');
        let status;
        if (got.full || got.amt >= monthly - 0.005) status = key > today ? 'ADVANCE PAYMENT' : 'PAID';
        else if (got.amt > 0) status = 'PARTIALLY PAID';
        else if (na || key > today) status = 'NOT APPLICABLE';
        else status = 'UNPAID';
        if (key <= today && !na && !got.full) m.outstanding += Math.max(0, monthly - got.amt);
        return [got.amt, status];
      });
    });
    m.payments = mine;
  });

  return {
    user: { email, role }, cfg, years, thisYear, month: +today.slice(5) - 1, members, issues: role === 'Member' ? [] : issues,
    refreshed: Utilities.formatDate(now, 'Asia/Manila', 'MMM d, yyyy h:mm a')
  };
}

// "July", "July-September", "July, August" or "Annual", within Payment Year.
function allocate_(p, paid, monthly, annual, issues) {
  const y = +p['Payment Year'];
  const text = String(p['Payment For']).trim().toLowerCase();
  let amt = num_(p['Amount']);
  const idx = s => MONTHS.findIndex(m => m.toLowerCase() === s.trim() || m.slice(0, 3).toLowerCase() === s.trim());
  let list = [];
  const isAnnual = text === 'annual';
  if (isAnnual) list = MONTHS.map((_, i) => i);
  else if (/[-–]/.test(text)) {
    const [a, b] = text.split(/[-–]/).map(idx);
    if (a >= 0 && b >= a) for (let i = a; i <= b; i++) list.push(i);
  } else list = text.split(',').map(idx);
  if (!y || !amt || !list.length || list.includes(-1)) {
    issues.push('Payment ' + p['Payment ID'] + ': not allocated (check Amount, Payment For, Year)');
    return;
  }
  const rate = isAnnual ? annual / 12 : monthly;
  const coversYear = isAnnual && amt >= annual - 0.005;
  list.forEach(i => {
    const key = y + '-' + String(i + 1).padStart(2, '0');
    const slot = paid[key] || (paid[key] = { amt: 0, full: false });
    const use = Math.min(amt, Math.max(0, rate - slot.amt));
    slot.amt += use;
    amt -= use;
    if (coversYear) slot.full = true;
  });
  if (amt > 0.01) issues.push('Payment ' + p['Payment ID'] + ': ' + amt.toFixed(2) + ' exceeds the period listed');
}

function rows_(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('Missing worksheet: ' + name);
  const [head, ...body] = sheet.getDataRange().getValues();
  return body.filter(r => r.some(v => v !== '')).map(r => {
    const o = {};
    head.forEach((h, i) => o[String(h).trim()] = r[i] instanceof Date
      ? Utilities.formatDate(r[i], ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd')
      : String(r[i]).trim());
    return o;
  });
}

function num_(v) { return Number(String(v || '').replace(/[^\d.-]/g, '')) || 0; }

function duplicates_(list, key, issues) {
  const seen = new Set();
  list.forEach(r => {
    if (!r[key] || seen.has(r[key])) issues.push('Blank or duplicate ' + key + ': ' + r[key]);
    seen.add(r[key]);
  });
}
