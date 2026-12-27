const STAGE_DEFS = [
    { key: 'PRODUCTION', label: '1. Tuotanto (Koneistus)', short: 'Tuotanto' },
    { key: 'DEBURRING',  label: '2. Purseenpoisto', short: 'Purseenpoisto' },
    { key: 'ASSEMBLY',   label: '3. Kokoonpano', short: 'Kokoonpano' },
    { key: 'POST1',      label: '4. Jälkikäsittely 1', short: 'Jälkikäsittely 1', customNameField: 'post1_name' },
    { key: 'POST2',      label: '5. Jälkikäsittely 2', short: 'Jälkikäsittely 2', customNameField: 'post2_name' },
    { key: 'SHIPPING',   label: '6. Lähetystarkastus', short: 'Lähetystarkastus' }
];

function getBaseProductCode(code) {
    if (!code) return '';
    return String(code).trim().replace(/([-_. ]?(REV|R)?[0-9A-Z]{1,3})$/i, '') || String(code).trim();
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
}

function formatOperatorInitials(raw) {
    if (!raw) return '-';
    const s = String(raw).trim();
    const firstWord = s.split(' ')[0].replace(/[^a-zA-ZäöåÄÖÅ]/g, '');
    if (firstWord.length >= 2 && firstWord.length <= 4 && firstWord === firstWord.toUpperCase()) return firstWord;
    const words = s.replace(/\(.*?\)/g, '').trim().split(/\s+/);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return s.slice(0, 3).toUpperCase();
}

function isCheckSpec(spec) {
    const u = (spec.unit || '').trim().toUpperCase();
    return u === 'OK/NOK' || u === 'KYLLÄ/EI' || u === 'BOOL';
}

function formatCaseNumber(rowId) {
    if (!rowId) return 'ERO-?';
    const numPart = String(rowId).replace(/[^0-9]/g, '');
    return 'ERO-' + (numPart ? numPart.slice(-4) : String(rowId).slice(0, 4).toUpperCase());
}

async function sbFetch(path, options = {}) {
    const res = await fetch(SUPABASE_URL + '/rest/v1/' + path, {
        ...options,
        headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
            'Content-Type': 'application/json',
            ...(options.headers || {})
        }
    });
    if (!res.ok) throw new Error(await res.text());
    const text = await res.text();
    return text ? JSON.parse(text) : null;
}

const DEMO_SETUP_ATTACHMENTS = {
    'TM12345': { operator: 'MM', time: 'Eilen klo 14:10', fileName: 'TM12345_asetustarkastus.pdf', url: null },
    'TM12347': { operator: 'TT', time: 'Tänään klo 06:15', fileName: 'TM12347_asetustarkastus.pdf', url: null },
    'TM12351': { operator: 'LL', time: 'Eilen klo 15:00', fileName: 'TM12351_asetustarkastus.pdf', url: null },
    'TM12360': { operator: 'MM', time: 'Eilen klo 13:45', fileName: 'TM12360_asetustarkastus.pdf', url: null },
    'TM12371': { operator: 'LL', time: 'Eilen klo 14:00', fileName: 'TM12371_asetustarkastus.pdf', url: null }
};

function getSetupAttachments() {
    const saved = JSON.parse(localStorage.getItem('qc_setup_attachments') || '{}');
    return { ...DEMO_SETUP_ATTACHMENTS, ...saved };
}

function saveSetupAttachmentLocal(woId, info) {
    const saved = JSON.parse(localStorage.getItem('qc_setup_attachments') || '{}');
    saved[woId] = info;
    localStorage.setItem('qc_setup_attachments', JSON.stringify(saved));
}
