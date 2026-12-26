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

let currentWorkOrder = null;
let currentRevision = null;
let currentAllSpecs = [];
let currentSpecs = [];
let currentStageKey = 'PRODUCTION';
let currentWorkArea = 'PRODUCTION';
let woAllInspections = [];
let currentHistoryMode = 'wo';
let currentHistoryRows = [];
let allActiveOrders = [];
let allRevisionsMap = {};
let selectedMachineGroups = new Set();
let editingRowId = null;
let currentSortingMode = 'wo';
let selectedTrendMeasure = null;

const modalMachineSelect = document.getElementById('modal-machine-select');
[
    { prefix: 'B', count: 15 },
    { prefix: 'H', count: 15 },
    { prefix: 'I', count: 15 },
    { prefix: 'S', count: 20 }
].forEach(g => {
    for (let i = 1; i <= g.count; i++) {
        let id = g.prefix + i;
        let opt = document.createElement('option');
        opt.value = id;
        opt.textContent = id;
        modalMachineSelect.appendChild(opt);
    }
});

function switchTab(tab, btn) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.getElementById('view-' + tab).classList.add('active');
    btn.classList.add('active');
    if (tab === 'search') searchDatabase();
    if (tab === 'report') loadManagerReport();
}

function backToStart() {
    document.getElementById('view-measure').classList.remove('active');
    document.getElementById('view-start').classList.add('active');
    document.getElementById('start-filter').value = '';
    loadActiveWorkOrders();
    document.getElementById('header-machine-badge').style.display = 'none';
    document.title = 'Koneistamo QC - Laadunvalvonta';
}

function getStagesForWo(wo) {
    const rev = allRevisionsMap[wo.product_code];
    return (rev && Array.isArray(rev.active_stages) && rev.active_stages.length > 0)
        ? rev.active_stages
        : ['PRODUCTION', 'SHIPPING'];
}

function setWorkArea(area) {
    currentWorkArea = area;
    ['PRODUCTION', 'POST', 'SHIPPING'].forEach(a => {
        const btn = document.getElementById('area-btn-' + a);
        const active = a === area;
        btn.style.background = active ? '#1e293b' : '#ffffff';
        btn.style.color = active ? '#ffffff' : '#0f172a';
    });

    const machineBtns = document.getElementById('machine-group-btns');
    const titleEl = document.getElementById('area-title');
    const subEl = document.getElementById('area-subtitle');

    if (area === 'PRODUCTION') {
        machineBtns.style.display = 'flex';
        titleEl.textContent = '🏭 Tuotannon työjono (Koneistus, Purseenpoisto, Kokoonpano)';
        subEl.textContent = 'Valitse koneosasto tai hae koneella / työnumerolla';
    } else if (area === 'POST') {
        machineBtns.style.display = 'none';
        titleEl.textContent = '🎨 Jälkikäsittelyjen tarkastusjono';
        subEl.textContent = 'Näyttää työt, joille on määritelty jälkikäsittely 1 tai 2';
    } else {
        machineBtns.style.display = 'none';
        titleEl.textContent = '🧼 Pesu- & Lähetystarkastusjono';
        subEl.textContent = 'Pesun jälkeinen kierre- ja pintatarkastus ennen lähetystä';
    }
    filterActiveList();
}
async function loadActiveWorkOrders() {
    const listDiv = document.getElementById('active-jobs-list');
    try {
        const [rows, revs] = await Promise.all([
            sbFetch('work_orders?status=eq.ACTIVE&select=*'),
            sbFetch('product_revisions?select=*')
        ]);
        allRevisionsMap = {};
        (revs || []).forEach(r => allRevisionsMap[r.product_code] = r);

        allActiveOrders = (rows || []).sort((a, b) => {
            const mA = a.machine_id || 'Z999';
            const mB = b.machine_id || 'Z999';
            return mA.localeCompare(mB, 'fi', { numeric: true });
        });
        setWorkArea(currentWorkArea);
    } catch (err) {
        listDiv.innerHTML = `<tr><td colspan="7" style="color:var(--err)">Virhe ladattaessa töitä: ${escapeHtml(err.message)}</td></tr>`;
    }
}

function setMachineGroup(group, btn) {
    if (group === 'ALL') selectedMachineGroups.clear();
    else if (selectedMachineGroups.has(group)) selectedMachineGroups.delete(group);
    else selectedMachineGroups.add(group);

    const isAll = selectedMachineGroups.size === 0;
    document.querySelectorAll('#machine-group-btns button').forEach(b => {
        const g = b.getAttribute('data-group');
        const active = (g === 'ALL' && isAll) || (g !== 'ALL' && selectedMachineGroups.has(g));
        b.style.background = active ? '#1e293b' : 'transparent';
        b.style.color = active ? '#ffffff' : '#475569';
    });
    filterActiveList();
}

function filterActiveList() {
    const q = document.getElementById('start-filter').value.trim().toUpperCase();
    const filtered = allActiveOrders.filter(wo => {
        const stages = getStagesForWo(wo);
        if (currentWorkArea === 'PRODUCTION') {
            if (!stages.some(s => ['PRODUCTION', 'DEBURRING', 'ASSEMBLY'].includes(s))) return false;
            const mId = (wo.machine_id || '').trim().toUpperCase();
            if (selectedMachineGroups.size > 0 && !selectedMachineGroups.has(mId.charAt(0))) return false;
        } else if (currentWorkArea === 'POST') {
            if (!stages.some(s => ['POST1', 'POST2'].includes(s))) return false;
        } else if (currentWorkArea === 'SHIPPING') {
            if (!stages.includes('SHIPPING')) return false;
        }

        if (!q) return true;
        return (wo.machine_id && wo.machine_id.toUpperCase().includes(q)) ||
            (wo.work_order_id && wo.work_order_id.toUpperCase().includes(q)) ||
            (wo.product_code && wo.product_code.toUpperCase().includes(q)) ||
            (wo.product_name && wo.product_name.toUpperCase().includes(q));
    });
    document.getElementById('active-count').textContent = filtered.length;
    renderActiveOrders(filtered);
}

function renderActiveOrders(list) {
    const thead = document.getElementById('active-jobs-head');
    const tbody = document.getElementById('active-jobs-list');

    if (currentWorkArea === 'PRODUCTION') {
        thead.innerHTML = '<tr><th style="width:85px;">Kone</th><th style="width:120px;">Työnumero</th><th style="width:180px;">Tuotekoodi</th><th>Nimike / Kappale</th><th>Asiakas</th><th style="width:90px;">Eräkoko</th><th style="width:110px; text-align:right;">Toiminto</th></tr>';
    } else if (currentWorkArea === 'POST') {
        thead.innerHTML = '<tr><th style="width:120px;">Työnumero</th><th style="width:180px;">Tuotekoodi</th><th>Nimike / Kappale</th><th>Jälkikäsittelyvaiheet</th><th style="width:90px;">Eräkoko</th><th style="width:110px; text-align:right;">Toiminto</th></tr>';
    } else {
        thead.innerHTML = '<tr><th style="width:120px;">Työnumero</th><th style="width:180px;">Tuotekoodi</th><th>Nimike / Kappale</th><th>Asiakas</th><th style="width:90px;">Eräkoko</th><th style="width:110px; text-align:right;">Toiminto</th></tr>';
    }

    if (!list || list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="color:var(--text-muted);">Ei hakua vastaavia töitä tässä osiossa.</td></tr>';
        return;
    }
    tbody.innerHTML = '';
    list.forEach(wo => {
        const rev = allRevisionsMap[wo.product_code];
        const obsBadge = (rev && rev.is_obsolete)
            ? ' <span style="background:#fef2f2; color:#b91c1c; border:1px solid #fca5a5; padding:1px 4px; font-size:0.65rem; font-weight:700; border-radius:2px;">VANHA REV</span>'
            : '';
        const tr = document.createElement('tr');
        tr.style.cursor = 'pointer';

        if (currentWorkArea === 'PRODUCTION') {
            tr.innerHTML = `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(wo.machine_id || '-')}</td>` +
                `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(wo.work_order_id)}</td>` +
                `<td style="font-family:Consolas,monospace; font-weight:600;">${escapeHtml(wo.product_code)}${obsBadge}</td>` +
                `<td>${escapeHtml(wo.product_name)}</td>` +
                `<td style="color:#475569;">${escapeHtml(wo.customer_name || '-')}</td>` +
                `<td style="font-family:Consolas,monospace;">${wo.batch_size ? wo.batch_size + ' kpl' : '-'}</td>` +
                `<td style="text-align:right; font-weight:600;">Avaa &raquo;</td>`;
        } else if (currentWorkArea === 'POST') {
            const stages = getStagesForWo(wo);
            const pNames = [];
            if (stages.includes('POST1')) pNames.push((rev && rev.post1_name) || 'Jälkikäsittely 1');
            if (stages.includes('POST2')) pNames.push((rev && rev.post2_name) || 'Jälkikäsittely 2');
            tr.innerHTML = `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(wo.work_order_id)}</td>` +
                `<td style="font-family:Consolas,monospace; font-weight:600;">${escapeHtml(wo.product_code)}${obsBadge}</td>` +
                `<td>${escapeHtml(wo.product_name)}</td>` +
                `<td style="font-weight:600; color:#1e293b;">${escapeHtml(pNames.join(' + '))}</td>` +
                `<td style="font-family:Consolas,monospace;">${wo.batch_size ? wo.batch_size + ' kpl' : '-'}</td>` +
                `<td style="text-align:right; font-weight:600;">Tarkasta &raquo;</td>`;
        } else {
            tr.innerHTML = `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(wo.work_order_id)}</td>` +
                `<td style="font-family:Consolas,monospace; font-weight:600;">${escapeHtml(wo.product_code)}${obsBadge}</td>` +
                `<td>${escapeHtml(wo.product_name)}</td>` +
                `<td style="color:#475569;">${escapeHtml(wo.customer_name || '-')}</td>` +
                `<td style="font-family:Consolas,monospace;">${wo.batch_size ? wo.batch_size + ' kpl' : '-'}</td>` +
                `<td style="text-align:right; font-weight:600;">Lähetystarkastus &raquo;</td>`;
        }
        tr.onclick = () => openWorkOrder(wo);
        tbody.appendChild(tr);
    });
}

loadActiveWorkOrders();

let setupAttachments = {
    'TM12345': { operator: 'MM', time: 'Eilen klo 14:10', fileName: 'TM12345_asetustarkastus.pdf', url: null },
    'TM12347': { operator: 'TT', time: 'Tänään klo 06:15', fileName: 'TM12347_asetustarkastus.pdf', url: null },
    'TM12351': { operator: 'LL', time: 'Eilen klo 15:00', fileName: 'TM12351_asetustarkastus.pdf', url: null },
    'TM12360': { operator: 'MM', time: 'Eilen klo 13:45', fileName: 'TM12360_asetustarkastus.pdf', url: null },
    'TM12371': { operator: 'LL', time: 'Eilen klo 14:00', fileName: 'TM12371_asetustarkastus.pdf', url: null }
};

function updateSetupBar() {
    if (!currentWorkOrder) return;
    const info = setupAttachments[currentWorkOrder.work_order_id];
    const statusEl = document.getElementById('setup-status-text');
    const viewBtn = document.getElementById('btn-view-setup');

    if (info) {
        statusEl.innerHTML = `<strong style="color:#15803d;">LIITETTY</strong> &nbsp;<strong>${escapeHtml(info.fileName)}</strong> (${escapeHtml(info.operator)}, ${escapeHtml(info.time)})`;
        viewBtn.style.display = 'inline-block';
    } else {
        statusEl.innerHTML = `<strong style="color:#b91c1c;">PUUTTUU</strong> &nbsp;Ei vielä liitettyä asetustarkastusta`;
        viewBtn.style.display = 'none';
    }
}

function handleSetupFile(input) {
    if (!input.files || !input.files[0] || !currentWorkOrder) return;
    const file = input.files[0];
    const code = prompt('Anna asetustarkastuksen liittäjän kirjainmerkki (esim. MM):', '');
    if (!code || !code.trim()) { input.value = ''; return; }
    setupAttachments[currentWorkOrder.work_order_id] = {
        operator: code.trim().toUpperCase(),
        time: new Date().toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' }),
        fileName: file.name,
        url: URL.createObjectURL(file)
    };
    updateSetupBar();
    input.value = '';
}

function viewSetupAttachment() {
    const info = setupAttachments[currentWorkOrder.work_order_id];
    if (!info) return;
    if (info.url) window.open(info.url, '_blank');
    else alert(`Asetustarkastuksen liite (Demo):\n\nTiedosto: ${info.fileName}\nTarkastaja: ${info.operator}\nAika: ${info.time}`);
}
function getStageLabel(stageKey) {
    const def = STAGE_DEFS.find(s => s.key === stageKey);
    if (!def) return stageKey || 'Tuotanto';
    if (stageKey === 'POST1' && currentRevision && currentRevision.post1_name) return currentRevision.post1_name;
    if (stageKey === 'POST2' && currentRevision && currentRevision.post2_name) return currentRevision.post2_name;
    return def.short;
}

function updateRevisionBanner() {
    const bar = document.getElementById('revision-alert-bar');
    if (!currentRevision || !currentRevision.is_obsolete) {
        bar.style.display = 'none';
        return;
    }
    const replText = currentRevision.replaced_by
        ? ` Nykyinen voimassa oleva revisio on <strong>${escapeHtml(currentRevision.replaced_by)}</strong>.`
        : '';
    const noteText = currentRevision.notes ? ` (${escapeHtml(currentRevision.notes)})` : '';
    bar.innerHTML = `<strong>⚠️ HUOMIO – VANHA REVISIO (${escapeHtml(currentRevision.product_code)}):</strong> Tämä tuotekoodi on merkitty arkistoiduksi vanhaksi revisioksi.${replText}${noteText}`;
    bar.style.display = 'block';
}

async function updateClaimBar() {
    const bar = document.getElementById('claim-alert-bar');
    if (!currentWorkOrder) { bar.style.display = 'none'; return; }

    const baseCode = (currentRevision && currentRevision.base_code)
        ? currentRevision.base_code
        : getBaseProductCode(currentWorkOrder.product_code);

    try {
        const claims = await sbFetch('erp_claims?product_code=ilike.' + encodeURIComponent(baseCode + '*') + '&order=claim_date.desc');
        if (claims && claims.length > 0) {
            const listHtml = claims.map(c => {
                const dt = new Date(c.claim_date).toLocaleDateString('fi-FI');
                const revTag = c.product_code !== currentWorkOrder.product_code ? ` [${escapeHtml(c.product_code)}]` : '';
                return `<div>&bull; <strong>${escapeHtml(c.claim_number)}${revTag} (${dt}):</strong> ${escapeHtml(c.description)}</div>`;
            }).join('');
            bar.innerHTML = `<div style="font-weight:700; margin-bottom:2px;">HUOMIO – TUOTEPERHEELLÄ (${escapeHtml(baseCode)}) AIEMPIA REKLAMAATIOITA ERPISSÄ (${claims.length} kpl):</div>${listHtml}`;
            bar.style.display = 'block';
        } else {
            bar.style.display = 'none';
        }
    } catch (err) {
        bar.style.display = 'none';
    }
}

function getVisibleStagesForCurrentArea() {
    const allStages = (currentRevision && Array.isArray(currentRevision.active_stages) && currentRevision.active_stages.length > 0)
        ? currentRevision.active_stages
        : ['PRODUCTION', 'SHIPPING'];

    if (currentWorkArea === 'PRODUCTION') {
        return allStages.filter(s => ['PRODUCTION', 'DEBURRING', 'ASSEMBLY'].includes(s));
    }
    if (currentWorkArea === 'POST') {
        return allStages.filter(s => ['POST1', 'POST2'].includes(s));
    }
    return allStages.filter(s => s === 'SHIPPING');
}
function renderStageBar() {
    const bar = document.getElementById('wo-stage-bar');
    const stages = getVisibleStagesForCurrentArea();

    if (stages.length === 0) {
        bar.style.display = 'none';
        return;
    }

    if (!stages.includes(currentStageKey)) currentStageKey = stages[0];

    const areaTag = currentWorkArea === 'PRODUCTION' ? '🏭 Tuotanto'
        : (currentWorkArea === 'POST' ? '🎨 Jälkikäsittely' : '🧼 Pesu & Lähetys');

    bar.style.display = 'flex';
    bar.innerHTML = `<span style="font-size:0.74rem; font-weight:800; text-transform:uppercase; color:#1e293b; margin-right:6px;">${areaTag}:</span>`;

    stages.forEach(stKey => {
        const label = getStageLabel(stKey);
        const stageChecks = woAllInspections.filter(i => (i.inspection_type || 'PRODUCTION') === stKey || (stKey === 'PRODUCTION' && i.inspection_type === 'Sarjatarkastus'));
        const hasAny = stageChecks.length > 0;
        const hasFail = stageChecks.some(i => !i.is_passed);

        let statusDot = '<span style="color:#64748b; font-size:0.72rem;">(Odottaa)</span>';
        if (hasFail) statusDot = '<span style="color:#b91c1c; font-weight:800;">✕</span>';
        else if (hasAny) statusDot = '<span style="color:#15803d; font-weight:800;">✓</span>';

        const active = stKey === currentStageKey;
        const btn = document.createElement('button');
        btn.className = 'btn';
        btn.style.background = active ? '#1e293b' : '#ffffff';
        btn.style.color = active ? '#ffffff' : '#0f172a';
        btn.style.borderColor = active ? '#1e293b' : '#94a3b8';
        btn.innerHTML = `${escapeHtml(label)} ${active ? '' : statusDot}`;
        btn.onclick = () => selectWorkOrderStage(stKey);
        bar.appendChild(btn);
    });
}

function selectWorkOrderStage(stageKey) {
    currentStageKey = stageKey;
    document.getElementById('stage-sheet-title').textContent = getStageLabel(stageKey);
    document.getElementById('setup-bar-wrapper').style.display = stageKey === 'PRODUCTION' ? 'flex' : 'none';

    const showMachineCol = (currentWorkArea === 'PRODUCTION');
   currentSpecs = currentAllSpecs.filter(s => (s.stage || 'PRODUCTION') === stageKey && !s.is_aql);


    let headHtml = `<tr><th>Aika</th><th>${showMachineCol ? 'Työ / Kone' : 'Työnumero'}</th>`;
    currentSpecs.forEach(s => {
        if (isCheckSpec(s)) {
            headHtml += `<th>${escapeHtml(s.measure_name)}<span class="th-tol">Kuittaus (Kyllä / Ei)</span></th>`;
        } else {
            const min = (Number(s.nominal_value) + Number(s.tol_minus)).toFixed(3);
            const max = (Number(s.nominal_value) + Number(s.tol_plus)).toFixed(3);
            headHtml += `<th>${escapeHtml(s.measure_name)}<span class="th-tol">${s.nominal_value} (${min}..${max} ${escapeHtml(s.unit)})</span></th>`;
        }
    });
    headHtml += '<th>Huomiot / Poikkeaman syy</th><th style="width:120px;">Erotteluun</th><th style="width:95px;">Tila</th><th style="width:80px; text-align:center;">Kirjaaja</th><th style="width:85px; text-align:right;">Toiminto</th></tr>';
    document.getElementById('sheet-head').innerHTML = headHtml;

    renderStageBar();
    loadWorkOrderHistory(currentHistoryMode);
}
async function openWorkOrder(wo) {
    currentWorkOrder = wo;
    const mBadge = document.getElementById('header-machine-badge');
    if (currentWorkArea === 'PRODUCTION') {
        mBadge.textContent = wo.machine_id || '-';
        mBadge.style.display = 'inline-block';
    } else {
        mBadge.textContent = currentWorkArea === 'POST' ? 'JÄLKIKÄS.' : 'LÄHETYS';
        mBadge.style.display = 'inline-block';
    }
    document.title = `${wo.work_order_id} – Koneistamo QC`;

    currentHistoryMode = 'wo';
    document.getElementById('view-start').classList.remove('active');
    document.getElementById('view-measure').classList.add('active');

    const machineDetailHtml = currentWorkArea === 'PRODUCTION'
        ? `<div><span>Kone (ERP)</span><strong>${escapeHtml(wo.machine_id || '-')}</strong></div>`
        : '';

    document.getElementById('erp-details').innerHTML = `
        <div><span>Työnumero</span><strong>${escapeHtml(wo.work_order_id)}</strong></div>
        ${machineDetailHtml}
        <div><span>Tuotekoodi</span><strong>${escapeHtml(wo.product_code)}</strong></div>
        <div><span>Nimike</span><strong>${escapeHtml(wo.product_name)}</strong></div>
        <div><span>Eräkoko</span><strong>${wo.batch_size || '-'} kpl</strong></div>
    `;

    const [revRows, specs, woInsp] = await Promise.all([
        sbFetch('product_revisions?product_code=eq.' + encodeURIComponent(wo.product_code)),
        sbFetch('product_specs?product_code=eq.' + encodeURIComponent(wo.product_code) + '&select=*'),
        sbFetch('inspections?work_order_id=eq.' + encodeURIComponent(wo.work_order_id) + '&select=*')
    ]);

    currentRevision = (revRows && revRows[0]) ? revRows[0] : null;
    currentAllSpecs = specs || [];
    woAllInspections = woInsp || [];

    updateRevisionBanner();
    updateSetupBar();
    updateClaimBar();

    const visibleStages = getVisibleStagesForCurrentArea();
    currentStageKey = visibleStages[0] || 'PRODUCTION';

   selectWorkOrderStage(currentStageKey);
    loadSortingSignals('wo');
    updateAqlBar();
    
    
}

function getAqlSpecsForWo() {
    return (currentAllSpecs || []).filter(s => Boolean(s.is_aql));
}

function getAqlInspectionsForWo() {
    return (woAllInspections || []).filter(i => i.inspection_type === 'AQL');
}

function getAqlProgressForSpec(spec) {
    const batchSize = (currentWorkOrder && currentWorkOrder.batch_size) || 50;
    const plan = calculateAqlPlan(batchSize, spec.aql_level, spec.aql_value, spec.aql_fixed_qty);
    const doneAqls = getAqlInspectionsForWo();

    let inspectedTotal = 0;
    let defectsTotal = 0;

    doneAqls.forEach(row => {
        const m = (row.measurements || []).find(item => item.spec_id === spec.id || item.measure_name === spec.measure_name);
        if (m) {
            inspectedTotal += Number(m.shift_qty || 0);
            defectsTotal += Number(m.value || 0);
        }
    });

    const remaining = Math.max(0, plan.sampleSize - inspectedTotal);
    const isRejected = defectsTotal >= plan.re;
    const isCompleted = inspectedTotal >= plan.sampleSize;

    return { plan, inspectedTotal, defectsTotal, remaining, isRejected, isCompleted };
}

function updateAqlBar() {
    const bar = document.getElementById('aql-action-bar');
    const aqlSpecs = getAqlSpecsForWo();

    if (!currentWorkOrder || aqlSpecs.length === 0) {
        bar.style.display = 'none';
        return;
    }

    bar.style.display = 'flex';
    const doneAqls = getAqlInspectionsForWo();
    const viewBtn = document.getElementById('btn-view-aql');
    const doBtn = document.getElementById('btn-do-aql');
    const infoDiv = document.getElementById('aql-bar-info');
    const batch = currentWorkOrder.batch_size || 50;

    const progresses = aqlSpecs.map(s => ({ spec: s, ...getAqlProgressForSpec(s) }));
    const anyRejected = progresses.some(p => p.isRejected);
    const allCompleted = progresses.every(p => p.isCompleted);

    let statusBadge = '<span style="background:#dbeafe; color:#1e40af; border:1px solid #93c5fd; padding:2px 7px; font-weight:800; border-radius:2px;">KESKEN / VUOROJAOKAINEN</span>';
    if (anyRejected) {
        statusBadge = '<span style="background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5; padding:2px 7px; font-weight:800; border-radius:2px;">✕ HYLÄTTY (VIRHERAJA YLITETTY)</span>';
    } else if (allCompleted) {
        statusBadge = '<span style="background:#dcfce7; color:#15803d; border:1px solid #86efac; padding:2px 7px; font-weight:800; border-radius:2px;">✓ HYVÄKSYTTY (KOKO ERÄ TÄYNNÄ)</span>';
    }

    const summaryLines = progresses.map(p =>
        `<strong>${escapeHtml(p.spec.measure_name)}:</strong> tarkastettu <strong>${p.inspectedTotal} / ${p.plan.sampleSize} kpl</strong> (jäljellä ${p.remaining} kpl, virheet ${p.defectsTotal} / max ${p.plan.ac})`
    ).join(' &nbsp;|&nbsp; ');

    infoDiv.innerHTML = `
        <div style="font-weight:800; color:#1e3a8a; font-size:0.88rem;">📊 AQL-OTANTASEURANTA (Valmistuserä: ${batch} kpl) ${statusBadge}</div>
        <div style="font-size:0.78rem; color:#1e40af; margin-top:3px;">${summaryLines}</div>
    `;

    if (doneAqls.length > 0) {
        viewBtn.style.display = 'inline-block';
        document.getElementById('aql-done-count').textContent = doneAqls.length;
        doBtn.textContent = allCompleted ? '+ Kirjaa lisä-AQL' : '📊 Tee vuoron AQL-mittaus';
    } else {
        viewBtn.style.display = 'none';
        doBtn.textContent = '📊 Tee AQL-mittaus';
    }
}
function handleAqlInitials(input) {
    input.value = input.value.replace(/[^a-zA-ZäöåÄÖÅ]/g, '').toUpperCase();
    const code = input.value;
    const nameEl = document.getElementById('aql-operator-name');
    if (!code) { nameEl.textContent = 'Syötä kirjainmerkki'; nameEl.style.color = '#b91c1c'; }
    else if (OPERATOR_CODES[code]) { nameEl.textContent = `${code} – ${OPERATOR_CODES[code]}`; nameEl.style.color = '#15803d'; }
    else { nameEl.textContent = `${code} (OK)`; nameEl.style.color = '#0f172a'; }
}

let activeAqlItems = [];

function openAqlModal() {
    if (!currentWorkOrder) return;
    const aqlSpecs = getAqlSpecsForWo();
    const batchSize = currentWorkOrder.batch_size || 50;

    document.getElementById('aql-modal-title').textContent = '📊 Tee AQL-mittaus (Syötä vuorossa tarkastettava määrä)';
    document.getElementById('aql-save-btn').style.display = 'inline-block';
    document.getElementById('aql-initials').value = '';
    handleAqlInitials(document.getElementById('aql-initials'));
    document.getElementById('aql-wo-summary').innerHTML = `Työ: <strong>${escapeHtml(currentWorkOrder.work_order_id)}</strong> | Tuote: <strong>${escapeHtml(currentWorkOrder.product_code)}</strong> | Valmistuserä: <strong>${batchSize} kpl</strong>`;

    const body = document.getElementById('aql-modal-body');
    body.innerHTML = '';
    activeAqlItems = [];

    aqlSpecs.forEach((spec, idx) => {
        const prog = getAqlProgressForSpec(spec);
        const isCheck = isCheckSpec(spec);
        const mode = isCheck ? 'COUNTER' : (spec.aql_input_mode || 'BOTH');
        const minTol = Number(spec.nominal_value) + Number(spec.tol_minus);
        const maxTol = Number(spec.nominal_value) + Number(spec.tol_plus);
        const defaultShiftQty = prog.remaining > 0 ? Math.min(prog.remaining, 15) : 5;

        activeAqlItems.push({
            spec,
            prog,
            isCheck,
            mode,
            minTol,
            maxTol,
            shiftQty: defaultShiftQty,
            defectCount: 0,
            manualVerdict: null
        });

        const stageName = getStageLabel(spec.stage || 'PRODUCTION');
        const specSub = isCheck
            ? 'Tarkastuskohde (OK / EI OK)'
            : `Nimellis: <strong>${spec.nominal_value}</strong> (${minTol.toFixed(3)} .. ${maxTol.toFixed(3)} ${escapeHtml(spec.unit)})`;

        const card = document.createElement('div');
        card.style.cssText = 'border:1px solid #94a3b8; border-left:4px solid #1d4ed8; padding:0.85rem; background:#ffffff; border-radius:2px;';
        card.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:8px; border-bottom:1px solid #e2e8f0; padding-bottom:6px;">
                <div>
                    <span style="font-size:0.7rem; font-weight:700; text-transform:uppercase; color:#475569;">${escapeHtml(stageName)}</span>
                    <div style="font-size:0.98rem; font-weight:800; color:#0f172a;">${escapeHtml(spec.measure_name)}</div>
                    <div style="font-size:0.78rem; color:#334155; font-family:Consolas,monospace;">${specSub}</div>
                </div>
                <div style="text-align:right;">
                    <div style="background:#eff6ff; border:1px solid #bfdbfe; color:#1e3a8a; padding:4px 8px; border-radius:2px; font-size:0.76rem;">
                        Koko erän AQL-tavoite: <strong>${prog.plan.sampleSize} kpl</strong> (Tarkastettu: <strong>${prog.inspectedTotal} kpl</strong>, jäljellä: <strong>${prog.remaining} kpl</strong>)<br>
                        Koko erän virheraja: Hyväksy (Ac) <strong>${prog.plan.ac}</strong> / Hylkää (Re) <strong>${prog.plan.re}</strong> (Aiemmat virheet: <strong>${prog.defectsTotal} kpl</strong>)
                    </div>
                    <div id="aql-item-status-${idx}" style="margin-top:5px; font-weight:800; font-size:0.85rem;"></div>
                </div>
            </div>

            <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-top:8px; background:#f1f5f9; padding:8px 10px; border-radius:2px; border:1px solid #cbd5e1;">
                <label style="margin:0; font-weight:800; font-size:0.82rem; color:#0f172a;">Tässä vuorossa tarkastettava määrä (kpl):</label>
                <input type="number" min="1" max="500" value="${defaultShiftQty}" id="aql-shift-qty-${idx}"
                       style="width:90px; margin:0; font-size:1rem; font-weight:800; text-align:right; font-family:Consolas,monospace; border:2px solid #1d4ed8;"
                       onchange="rebuildAqlItemInputs(${idx})" oninput="rebuildAqlItemInputs(${idx})">
                <span style="font-size:0.76rem; color:#475569;">(Syötä vuoron nopeuden ja ajomäärän mukaan – kasvattaa koko erän AQL-kertymää)</span>
            </div>

            <div id="aql-inputs-area-${idx}"></div>

            <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px; padding-top:6px; border-top:1px dashed #cbd5e1; flex-wrap:wrap; gap:8px;">
                <span style="font-size:0.75rem; font-weight:700; color:#475569;">Vuoron tarkastuksen kuittaus:</span>
                <div style="display:flex; gap:6px;">
                    <button type="button" id="aql-verdict-ok-${idx}" class="btn" style="font-weight:700;" onclick="setManualAqlVerdict(${idx}, true)">✓ OK</button>
                    <button type="button" id="aql-verdict-nok-${idx}" class="btn" style="font-weight:700;" onclick="setManualAqlVerdict(${idx}, false)">✕ EI OK (Hylätty)</button>
                </div>
            </div>
        `;
        body.appendChild(card);
        rebuildAqlItemInputs(idx);
    });

    const noteDiv = document.createElement('div');
    noteDiv.innerHTML = `
        <label style="display:block; font-size:0.78rem; font-weight:700; margin-bottom:4px;">Vuoron huomiot / Poikkeaman kuvaus:</label>
        <input type="text" id="aql-notes" placeholder="Esim. Iltavuoron mittaus edellisen vuoron kappaleista..." style="margin:0; padding:6px 8px;">
    `;
    body.appendChild(noteDiv);

    document.getElementById('aql-modal').classList.add('open');
}

function rebuildAqlItemInputs(idx) {
    const item = activeAqlItems[idx];
    const qtyInput = document.getElementById(`aql-shift-qty-${idx}`);
    const qty = Math.max(1, Math.min(500, parseInt(qtyInput.value, 10) || 1));
    item.shiftQty = qty;

    const prevVals = [];
    for (let n = 0; n < 500; n++) {
        const el = document.getElementById(`aql-val-${idx}-${n}`);
        if (!el) break;
        prevVals.push(el.value);
    }
    const prevDefects = document.getElementById(`aql-defects-${idx}`)?.value || '0';

    const area = document.getElementById(`aql-inputs-area-${idx}`);
    let html = '';

    if (!item.isCheck && (item.mode === 'VALUES' || item.mode === 'BOTH')) {
        let cells = '';
        for (let n = 0; n < qty; n++) {
            const val = prevVals[n] !== undefined ? prevVals[n] : '';
            cells += `
                <div style="display:flex; flex-direction:column; gap:2px;">
                    <span style="font-size:0.65rem; color:#64748b; text-align:center;">#${n + 1}</span>
                    <input type="number" step="0.001" id="aql-val-${idx}-${n}" value="${val}" class="m-input"
                           style="padding:4px 5px; font-size:0.85rem; text-align:center;"
                           oninput="recalcAqlItem(${idx})">
                </div>
            `;
        }
        html += `
            <div style="margin-top:8px;">
                <div style="font-size:0.74rem; font-weight:700; color:#334155; margin-bottom:4px;">Mitatut arvot kappaleittain (1 – ${qty} kpl):</div>
                <div style="display:grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap:6px;">${cells}</div>
            </div>
        `;
    }

    if (item.mode === 'COUNTER' || item.mode === 'BOTH') {
        html += `
            <div style="display:flex; align-items:center; gap:12px; margin-top:8px; background:#f8fafc; padding:8px; border:1px solid #cbd5e1; border-radius:2px;">
                <label style="margin:0; font-weight:700; font-size:0.8rem; color:#0f172a;">Havaitut virheelliset kappaleet tässä vuorossa (kpl):</label>
                <input type="number" min="0" max="${qty}" value="${prevDefects}" id="aql-defects-${idx}"
                       style="width:85px; margin:0; font-size:1rem; font-weight:800; text-align:right; font-family:Consolas,monospace;"
                       oninput="recalcAqlItem(${idx})">
                <span style="font-size:0.75rem; color:#475569;">/ ${qty} tarkastettua</span>
            </div>
        `;
    }

    area.innerHTML = html;
    recalcAqlItem(idx);
}

function setManualAqlVerdict(idx, isOk) {
    activeAqlItems[idx].manualVerdict = isOk;
    recalcAqlItem(idx);
}

function recalcAqlItem(idx) {
    const item = activeAqlItems[idx];
    let outOfTolCount = 0;

    if (!item.isCheck && (item.mode === 'VALUES' || item.mode === 'BOTH')) {
        for (let n = 0; n < item.shiftQty; n++) {
            const inp = document.getElementById(`aql-val-${idx}-${n}`);
            if (!inp || inp.value === '') {
                if (inp) inp.className = 'm-input';
                continue;
            }
            const v = parseFloat(inp.value);
            const ok = v >= item.minTol && v <= item.maxTol;
            inp.className = ok ? 'm-input valid' : 'm-input invalid';
            if (!ok) outOfTolCount++;
        }
    }

    const defInput = document.getElementById(`aql-defects-${idx}`);
    let shiftDefects = outOfTolCount;
    if (defInput) {
        if (item.mode === 'BOTH' && outOfTolCount > Number(defInput.value)) {
            defInput.value = outOfTolCount;
        }
        shiftDefects = parseInt(defInput.value, 10) || 0;
    }

    item.defectCount = shiftDefects;
    const cumulativeDefects = item.prog.defectsTotal + shiftDefects;
    const autoPassed = cumulativeDefects <= item.prog.plan.ac;
    const finalPassed = item.manualVerdict !== null ? item.manualVerdict : autoPassed;
    item.finalPassed = finalPassed;

    const statusEl = document.getElementById(`aql-item-status-${idx}`);
    statusEl.innerHTML = finalPassed
        ? `<span style="color:#15803d;">✓ OK (Koko erän virheet yhteensä: ${cumulativeDefects} / sallittu ${item.prog.plan.ac})</span>`
        : `<span style="color:#b91c1c;">✕ EI OK (Virheet yhteensä: ${cumulativeDefects} &ge; hylkäysraja ${item.prog.plan.re})</span>`;

    const btnOk = document.getElementById(`aql-verdict-ok-${idx}`);
    const btnNok = document.getElementById(`aql-verdict-nok-${idx}`);
    btnOk.style.background = finalPassed ? '#15803d' : '#ffffff';
    btnOk.style.color = finalPassed ? '#ffffff' : '#475569';
    btnNok.style.background = !finalPassed ? '#b91c1c' : '#ffffff';
    btnNok.style.color = !finalPassed ? '#ffffff' : '#475569';

    updateOverallAqlVerdict();
}

function updateOverallAqlVerdict() {
    const allOk = activeAqlItems.every(i => i.finalPassed);
    const el = document.getElementById('aql-overall-verdict');
    el.innerHTML = allOk
        ? `<span style="color:#15803d;">VUORON TULOS: ✓ OK (HYVÄKSYTTY)</span>`
        : `<span style="color:#b91c1c;">VUORON TULOS: ✕ EI OK (HYLÄTTY)</span>`;
}

async function saveAqlInspection() {
    const code = document.getElementById('aql-initials').value.trim().toUpperCase();
    if (!code || code.length < 2) {
        alert('Syötä tarkastajan kirjainmerkki ennen tallennusta!');
        document.getElementById('aql-initials').focus();
        return;
    }

    const allOk = activeAqlItems.every(i => i.finalPassed);
    const measuredData = activeAqlItems.map((item, idx) => {
        const sampleValues = [];
        if (!item.isCheck && (item.mode === 'VALUES' || item.mode === 'BOTH')) {
            for (let n = 0; n < item.shiftQty; n++) {
                const valStr = document.getElementById(`aql-val-${idx}-${n}`)?.value;
                if (valStr !== '' && valStr !== undefined) sampleValues.push(parseFloat(valStr));
            }
        }
        return {
            spec_id: item.spec.id,
            measure_name: item.spec.measure_name,
            name: `${item.spec.measure_name} (Vuoron otanta ${item.shiftQty} kpl / tavoite ${item.prog.plan.sampleSize} kpl)`,
            shift_qty: item.shiftQty,
            value: item.defectCount,
            unit: `virhettä`,
            ok: item.finalPassed,
            samples: sampleValues
        };
    });

    const btn = document.getElementById('aql-save-btn');
    btn.disabled = true;
    btn.textContent = 'Tallennetaan...';

    try {
        await sbFetch('inspections', {
            method: 'POST',
            headers: { 'Prefer': 'return=minimal' },
            body: JSON.stringify({
                work_order_id: currentWorkOrder.work_order_id,
                product_code: currentWorkOrder.product_code,
                machine_id: currentWorkOrder.machine_id || '-',
                operator_name: code,
                inspection_type: 'AQL',
                is_passed: allOk,
                measurements: measuredData,
                notes: document.getElementById('aql-notes').value.trim() || null,
                needs_sorting: !allOk,
                sorting_scope: !allOk ? 'ESTIMATED' : null,
                sorting_qty: 0,
                sorting_instruction: !allOk ? 'AQL-vuoromittaus EI OK (HYLÄTTY) – tarkasta vuoron erä' : null,
                sorting_status: !allOk ? 'OPEN' : null
            })
        });

        closeAqlModal();
        const freshInsp = await sbFetch('inspections?work_order_id=eq.' + encodeURIComponent(currentWorkOrder.work_order_id) + '&select=*&order=created_at.desc');
        woAllInspections = freshInsp || [];
        updateAqlBar();
        loadSortingSignals(currentSortingMode);
    } catch (err) {
        alert('Virhe AQL-tallennuksessa: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.textContent = 'TALLENNA AQL-MITTAUS';
    }
}

function openAqlHistoryModal() {
    const doneAqls = getAqlInspectionsForWo();
    document.getElementById('aql-modal-title').textContent = `📋 Tehdyt AQL-mittaukset – ${currentWorkOrder.work_order_id}`;
    document.getElementById('aql-save-btn').style.display = 'none';
    document.getElementById('aql-overall-verdict').textContent = '';

    const body = document.getElementById('aql-modal-body');
    body.innerHTML = doneAqls.map(row => {
        const dt = new Date(row.created_at).toLocaleString('fi-FI');
        const status = row.is_passed
            ? '<span style="color:#15803d; font-weight:800;">✓ OK (HYVÄKSYTTY)</span>'
            : '<span style="color:#b91c1c; font-weight:800;">✕ EI OK (HYLÄTTY)</span>';

        const rowsHtml = (row.measurements || []).map(m => {
            const samplesStr = (m.samples && m.samples.length > 0)
                ? `<div style="font-size:0.74rem; color:#475569; font-family:Consolas,monospace; margin-top:2px;">Mitatut arvot: ${m.samples.join(', ')}</div>`
                : '';
            return `<div style="padding:6px 0; border-bottom:1px solid #e2e8f0;">
                <div style="display:flex; justify-content:space-between;">
                    <strong>${escapeHtml(m.name)}</strong>
                    <span style="font-weight:700; color:${m.ok ? '#15803d' : '#b91c1c'};">${m.ok ? '✓ OK' : '✕ EI OK'} (${m.value} ${escapeHtml(m.unit)})</span>
                </div>
                ${samplesStr}
            </div>`;
        }).join('');

        return `<div style="border:1px solid #94a3b8; padding:0.8rem; background:#ffffff; border-radius:2px;">
            <div style="display:flex; justify-content:space-between; border-bottom:1px solid #cbd5e1; padding-bottom:5px; margin-bottom:6px;">
                <span><strong>${dt}</strong> &bull; Tarkastaja: <strong>${escapeHtml(formatOperatorInitials(row.operator_name))}</strong></span>
                <span>${status}</span>
            </div>
            ${rowsHtml}
            ${row.notes ? `<div style="margin-top:6px; font-size:0.78rem; color:#475569;"><strong>Huomio:</strong> ${escapeHtml(row.notes)}</div>` : ''}
        </div>`;
    }).join('');

    document.getElementById('aql-modal').classList.add('open');
}

function closeAqlModal() {
    document.getElementById('aql-modal').classList.remove('open');
}







async function loadWorkOrderHistory(mode) {
    if (!currentWorkOrder) return;
    currentHistoryMode = mode;
    const tbody = document.getElementById('sheet-body');
    const tag = document.getElementById('history-title-tag');

    document.getElementById('btn-hist-wo').style.background = mode === 'wo' ? '#1e293b' : '#ffffff';
    document.getElementById('btn-hist-wo').style.color = mode === 'wo' ? '#ffffff' : '#0f172a';
    document.getElementById('btn-hist-prod').style.background = mode === 'prod' ? '#1e293b' : '#ffffff';
    document.getElementById('btn-hist-prod').style.color = mode === 'prod' ? '#ffffff' : '#0f172a';

    tbody.innerHTML = `<tr><td colspan="${currentSpecs.length + 7}" style="color:#475569;">Ladataan mittapöytäkirjaa...</td></tr>`;

    const baseCode = (currentRevision && currentRevision.base_code)
        ? currentRevision.base_code
        : getBaseProductCode(currentWorkOrder.product_code);

    try {
        let path = 'inspections?select=*&order=created_at.desc&limit=80';
        if (mode === 'wo') {
            tag.textContent = currentWorkOrder.work_order_id;
            path += '&work_order_id=eq.' + encodeURIComponent(currentWorkOrder.work_order_id);
        } else {
            tag.textContent = baseCode + '* (koko tuoteperhe)';
            path += '&product_code=ilike.' + encodeURIComponent(baseCode + '*');
        }

        const rows = await sbFetch(path);
        if (mode === 'wo') {
            woAllInspections = rows || [];
            renderStageBar();
        }

        currentHistoryRows = (rows || []).filter(r => {
            const t = r.inspection_type || 'PRODUCTION';
            if (currentStageKey === 'PRODUCTION') return t === 'PRODUCTION' || t === 'Sarjatarkastus';
            return t === currentStageKey;
        });

        if (currentHistoryRows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="${currentSpecs.length + 7}" style="color:#475569;">Ei vielä kirjattuja tarkastuksia tälle vaiheelle. Klikkaa "+ Kirjaa uusi mittaus".</td></tr>`;
            const panel = document.getElementById('trend-panel');
            if (panel) panel.style.display = 'none';
            return;
        }

        tbody.innerHTML = '';
        currentHistoryRows.forEach((row, rIdx) => {
            const dt = new Date(row.created_at).toLocaleString('fi-FI');
            const tr = document.createElement('tr');
            if (!row.is_passed || row.needs_sorting) tr.style.background = '#fef2f2';

            const initials = formatOperatorInitials(row.operator_name);
            const revTag = (mode === 'prod' && row.product_code !== currentWorkOrder.product_code)
                ? ` <span style="font-size:0.7rem; background:#e2e8f0; padding:1px 4px; border-radius:2px;">${escapeHtml(row.product_code)}</span>`
                : '';

            const woColHtml = (currentWorkArea === 'PRODUCTION')
                ? `<strong style="font-family:Consolas,monospace;">${escapeHtml(row.work_order_id)}</strong> &bull; <strong style="font-family:Consolas,monospace;">${escapeHtml(row.machine_id)}</strong>${revTag}`
                : `<strong style="font-family:Consolas,monospace;">${escapeHtml(row.work_order_id)}</strong>${revTag}`;

            let cellsHtml = `<td>${dt}</td><td>${woColHtml}</td>`;

            currentSpecs.forEach(spec => {
                const found = (row.measurements || []).find(m => m.name === spec.measure_name);
                if (found) {
                    if (isCheckSpec(spec)) {
                        const isYes = Number(found.value) === 1 || found.ok;
                        cellsHtml += `<td style="font-weight:700; color:${isYes ? '#15803d' : '#b91c1c'};">${isYes ? '✓ KYLLÄ' : '✕ EI'}</td>`;
                    } else {
                        cellsHtml += `<td style="font-family:Consolas,monospace; font-weight:700; color:${found.ok ? '#15803d' : '#b91c1c'};">${found.value} <span style="font-weight:normal; font-size:0.74rem; color:#475569;">${escapeHtml(found.unit)}</span></td>`;
                    }
                } else {
                    cellsHtml += `<td style="color:#64748b;">-</td>`;
                }
            });

            const noteHtml = row.notes ? `<span style="color:#b45309; font-weight:600;">${escapeHtml(row.notes)}</span>` : '<span style="color:#94a3b8;">-</span>';
            const sortHtml = row.needs_sorting ? `<span style="color:#b91c1c; font-weight:700;">~${row.sorting_qty || '?'} kpl</span>` : '<span style="color:#94a3b8;">-</span>';
            const statusText = row.is_passed ? `<span style="color:#15803d; font-weight:700;">OK</span>` : `<span style="color:#b91c1c; font-weight:700;">POIKKEAMA</span>`;

            cellsHtml += `<td>${noteHtml}</td><td>${sortHtml}</td><td>${statusText}</td>` +
                `<td style="text-align:center; font-family:Consolas,monospace; font-weight:700; color:#0f172a;">${escapeHtml(initials)}</td>` +
                `<td style="text-align:right;"><button class="btn-edit" onclick="openMeasureModal(${rIdx})">Muokkaa</button></td>`;
            tr.innerHTML = cellsHtml;
            tbody.appendChild(tr);
        });

        renderTrendPanel();
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="${currentSpecs.length + 7}" style="color:#b91c1c;">Virhe: ${escapeHtml(err.message)}</td></tr>`;
    }
}
function renderTrendPanel() {
    const panel = document.getElementById('trend-panel');
    const btnsDiv = document.getElementById('trend-measure-btns');
    const statsDiv = document.getElementById('trend-stats-bar');
    const chartBox = document.getElementById('trend-chart-box');
    const numericSpecs = (currentSpecs || []).filter(s => !isCheckSpec(s));

    if (!panel || numericSpecs.length === 0 || !currentHistoryRows || currentHistoryRows.length === 0) {
        if (panel) panel.style.display = 'none';
        return;
    }

    panel.style.display = 'block';
    if (!selectedTrendMeasure || !numericSpecs.some(s => s.measure_name === selectedTrendMeasure)) {
        selectedTrendMeasure = numericSpecs[0].measure_name;
    }

    btnsDiv.innerHTML = '';
    numericSpecs.forEach(s => {
        const active = s.measure_name === selectedTrendMeasure;
        const btn = document.createElement('button');
        btn.className = 'btn';
        btn.textContent = s.measure_name;
        btn.style.background = active ? '#1e293b' : '#ffffff';
        btn.style.color = active ? '#ffffff' : '#0f172a';
        btn.onclick = () => { selectedTrendMeasure = s.measure_name; renderTrendPanel(); };
        btnsDiv.appendChild(btn);
    });

    const spec = numericSpecs.find(s => s.measure_name === selectedTrendMeasure);
    const nom = Number(spec.nominal_value);
    const minTol = nom + Number(spec.tol_minus);
    const maxTol = nom + Number(spec.tol_plus);

    const points = [...currentHistoryRows].reverse().map(row => {
        const m = (row.measurements || []).find(item => item.name === spec.measure_name);
        if (!m) return null;
        return { val: Number(m.value), ok: m.ok, dt: new Date(row.created_at).toLocaleString('fi-FI'), wo: row.work_order_id };
    }).filter(Boolean);

    if (points.length === 0) {
        statsDiv.innerHTML = '';
        chartBox.innerHTML = '<div style="padding:12px; color:#64748b;">Ei mittauspisteitä tälle mitalle.</div>';
        return;
    }

    const vals = points.map(p => p.val);
    const avgVal = vals.reduce((a, b) => a + b, 0) / vals.length;
    const diffFromNom = vals[vals.length - 1] - nom;
    statsDiv.innerHTML = `<span>Nimellis: <b>${nom.toFixed(3)}</b></span><span>Keskiarvo: <b>${avgVal.toFixed(3)}</b></span><span>Min / Max: <b>${Math.min(...vals).toFixed(3)} .. ${Math.max(...vals).toFixed(3)}</b></span><span>Viimeisin ero: <b>${diffFromNom >= 0 ? '+' : ''}${diffFromNom.toFixed(3)} ${escapeHtml(spec.unit)}</b></span>`;

    const W = 900, H = 175, padL = 65, padR = 25, padT = 20, padB = 26;
    const allY = [...vals, minTol, maxTol];
    const dataMin = Math.min(...allY), dataMax = Math.max(...allY);
    const marginY = (dataMax - dataMin) * 0.15 || 0.05;
    const yLow = dataMin - marginY, yHigh = dataMax + marginY;
    const toY = v => padT + ((yHigh - v) / (yHigh - yLow)) * (H - padT - padB);
    const toX = idx => points.length === 1 ? (padL + (W - padL - padR) / 2) : padL + (idx / (points.length - 1)) * (W - padL - padR);
    const yMaxLine = toY(maxTol), yMinLine = toY(minTol), yNomLine = toY(nom);
    const polyPoints = points.map((p, i) => `${toX(i).toFixed(1)},${toY(p.val).toFixed(1)}`).join(' ');
    const circlesHtml = points.map((p, i) => `<circle cx="${toX(i).toFixed(1)}" cy="${toY(p.val).toFixed(1)}" r="5" fill="${p.ok ? '#15803d' : '#b91c1c'}" stroke="#ffffff" stroke-width="1.5"><title>${p.dt} | Työ: ${p.wo} | Arvo: ${p.val} ${spec.unit}</title></circle>`).join('');

    chartBox.innerHTML = [
        `<svg viewBox="0 0 ${W} ${H}" style="width:100%; height:175px; display:block;">`,
        `<rect x="${padL}" y="${yMaxLine}" width="${W - padL - padR}" height="${Math.max(1, yMinLine - yMaxLine)}" fill="#f0fdf4" opacity="0.7"/>`,
        `<line x1="${padL}" y1="${yMaxLine}" x2="${W - padR}" y2="${yMaxLine}" stroke="#dc2626" stroke-width="1.5" stroke-dasharray="5,4"/>`,
        `<text x="${padL - 6}" y="${yMaxLine + 4}" text-anchor="end" fill="#dc2626" font-size="10" font-family="Consolas,monospace" font-weight="bold">${maxTol.toFixed(3)}</text>`,
        `<line x1="${padL}" y1="${yNomLine}" x2="${W - padR}" y2="${yNomLine}" stroke="#64748b" stroke-width="1" stroke-dasharray="2,3"/>`,
        `<text x="${padL - 6}" y="${yNomLine + 4}" text-anchor="end" fill="#475569" font-size="10" font-family="Consolas,monospace">${nom.toFixed(3)}</text>`,
        `<line x1="${padL}" y1="${yMinLine}" x2="${W - padR}" y2="${yMinLine}" stroke="#dc2626" stroke-width="1.5" stroke-dasharray="5,4"/>`,
        `<text x="${padL - 6}" y="${yMinLine + 4}" text-anchor="end" fill="#dc2626" font-size="10" font-family="Consolas,monospace" font-weight="bold">${minTol.toFixed(3)}</text>`,
        `<polyline fill="none" stroke="#1e293b" stroke-width="2" points="${polyPoints}"/>`,
        circlesHtml,
        `<text x="${padL}" y="${H - 6}" fill="#64748b" font-size="10">${points[0].dt}</text>`,
        `<text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="#64748b" font-size="10">${points[points.length - 1].dt} (${points.length} mittausta)</text>`,
        `</svg>`
    ].join('');
}
function formatCaseNumber(rowId) {
    if (!rowId) return 'ERO-?';
    const numPart = String(rowId).replace(/[^0-9]/g, '');
    return 'ERO-' + (numPart ? numPart.slice(-4) : String(rowId).slice(0, 4).toUpperCase());
}

async function loadSortingSignals(mode) {
    if (!currentWorkOrder) return;
    currentSortingMode = mode || currentSortingMode;
    const tbody = document.getElementById('sorting-signal-body');

    document.getElementById('btn-sort-wo').style.background = currentSortingMode === 'wo' ? '#991b1b' : '#ffffff';
    document.getElementById('btn-sort-wo').style.color = currentSortingMode === 'wo' ? '#ffffff' : '#0f172a';
    document.getElementById('btn-sort-all').style.background = currentSortingMode === 'all' ? '#991b1b' : '#ffffff';
    document.getElementById('btn-sort-all').style.color = currentSortingMode === 'all' ? '#ffffff' : '#0f172a';

    tbody.innerHTML = '<tr><td colspan="7" style="color:#7f1d1d;">Haetaan erottelukirjauksia...</td></tr>';

    try {
        let path = 'inspections?needs_sorting=eq.true&order=created_at.desc&limit=50';
        if (currentSortingMode === 'wo') {
            path += '&work_order_id=eq.' + encodeURIComponent(currentWorkOrder.work_order_id);
        }

        const rows = await sbFetch(path);
        if (!rows || rows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7" style="color:#475569;">Ei erottelukirjauksia valitulla suodatuksella.</td></tr>';
            return;
        }

        tbody.innerHTML = '';
        rows.forEach(row => {
            const dt = new Date(row.created_at).toLocaleString('fi-FI');
            const caseNo = formatCaseNumber(row.id);
            const scopeLabel = row.sorting_scope === 'FULL_BATCH'
                ? '<span style="color:#b91c1c; font-weight:700;">Koko ajettu satsi</span>'
                : '<span style="color:#0f172a; font-weight:600;">Arvioitu erä</span>';
            const qtyText = row.sorting_qty ? `~${row.sorting_qty} kpl` : 'Arvio avoin';
            const instrText = row.sorting_instruction || row.notes || '-';

            const tr = document.createElement('tr');
            tr.style.background = '#fef2f2';
            tr.innerHTML = `<td><span style="background:#991b1b; color:#ffffff; font-family:Consolas,monospace; font-weight:800; padding:3px 7px; border-radius:2px; font-size:0.82rem;">${escapeHtml(caseNo)}</span></td>` +
                `<td>${dt}</td>` +
                `<td><strong style="font-family:Consolas,monospace;">${escapeHtml(row.machine_id)}</strong> &bull; <strong style="font-family:Consolas,monospace;">${escapeHtml(row.work_order_id)}</strong><br><span style="font-size:0.74rem; color:#475569;">${escapeHtml(row.product_code)}</span></td>` +
                `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(formatOperatorInitials(row.operator_name))}</td>` +
                `<td>${scopeLabel}</td>` +
                `<td style="font-family:Consolas,monospace; font-weight:700; color:#b91c1c;">${qtyText}</td>` +
                `<td style="color:#0f172a;">${escapeHtml(instrText)}</td>`;
            tbody.appendChild(tr);
        });
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="7" style="color:#b91c1c;">Virhe: ${escapeHtml(err.message)}</td></tr>`;
    }
}
let productGuides = {};
let activeGuideIndex = 0;

function getGuidesForCurrentProduct() {
    if (!currentWorkOrder) return [];
    const code = currentWorkOrder.product_code;
    if (!productGuides[code]) {
        productGuides[code] = [{ title: `Mittausohje (${code})`, type: 'demo', url: null }];
    }
    return productGuides[code];
}

function renderGuideTabs() {
    const guides = getGuidesForCurrentProduct();
    const bar = document.getElementById('guide-tabs-bar');
    bar.innerHTML = '';
    guides.forEach((g, idx) => {
        const btn = document.createElement('button');
        btn.className = 'guide-tab' + (idx === activeGuideIndex ? ' active' : '');
        btn.textContent = g.title;
        btn.onclick = () => { activeGuideIndex = idx; renderGuideTabs(); renderGuideViewer(); };
        bar.appendChild(btn);
    });
}

function renderGuideViewer() {
    const guides = getGuidesForCurrentProduct();
    const viewer = document.getElementById('guide-viewer-area');
    const g = guides[activeGuideIndex];
    if (!g) { viewer.innerHTML = ''; return; }

    if (g.type === 'pdf') {
        viewer.innerHTML = `<iframe src="${g.url}" style="width:100%; height:100%; border:none; background:#fff;"></iframe>`;
    } else if (g.type === 'image') {
        viewer.innerHTML = `<img src="${g.url}" alt="${escapeHtml(g.title)}" style="max-width:100%; max-height:100%; object-fit:contain;">`;
    } else {
        const specListHtml = currentSpecs.map((s, i) => {
            if (isCheckSpec(s)) return `<li><strong>Kohta ${i + 1}:</strong> ${escapeHtml(s.measure_name)} (OK / NOK)</li>`;
            const min = (Number(s.nominal_value) + Number(s.tol_minus)).toFixed(3);
            const max = (Number(s.nominal_value) + Number(s.tol_plus)).toFixed(3);
            return `<li><strong>Mitta ${i + 1} (${escapeHtml(s.measure_name)}):</strong> ${s.nominal_value} ${escapeHtml(s.unit)} (${min} .. ${max})</li>`;
        }).join('');

        viewer.innerHTML = [
            `<div style="background:#ffffff; border:1px solid #94a3b8; padding:1.2rem; max-width:520px; width:100%; border-radius:3px;">`,
            `<div style="font-size:0.75rem; font-weight:700; color:#475569; text-transform:uppercase;">Työpiirustus & Ohje – ${escapeHtml(getStageLabel(currentStageKey))}</div>`,
            `<div style="font-size:1.05rem; font-weight:800; color:#0f172a; margin-bottom:10px; border-bottom:1px solid #cbd5e1; padding-bottom:6px;">${escapeHtml(currentWorkOrder.product_code)} – ${escapeHtml(currentWorkOrder.product_name)}</div>`,
            `<ul style="margin:0 0 10px 1.2rem; padding:0; font-size:0.84rem; line-height:1.6;">${specListHtml || '<li>Ei määriteltyjä mittoja tälle vaiheelle.</li>'}</ul>`,
            `<div style="font-size:0.76rem; color:#475569; background:#f1f5f9; padding:8px; border-radius:2px;">Voit tuoda oman <strong>.pdf</strong>- tai <strong>.jpg/.png</strong>-ohjeen yläkulman <em>"+ Tuo ohje"</em> -napista.</div>`,
            `</div>`
        ].join('');
    }
}

function handleGuideUpload(input) {
    if (!input.files || !input.files[0] || !currentWorkOrder) return;
    const file = input.files[0];
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    const guides = getGuidesForCurrentProduct();
    guides.push({ title: file.name, type: isPdf ? 'pdf' : 'image', url: URL.createObjectURL(file) });
    activeGuideIndex = guides.length - 1;
    renderGuideTabs();
    renderGuideViewer();
    input.value = '';
}
function handleInitialsInput(input) {
    input.value = input.value.replace(/[^a-zA-ZäöåÄÖÅ]/g, '').toUpperCase();
    const code = input.value;
    const nameEl = document.getElementById('modal-operator-name');
    if (!code) { nameEl.textContent = 'Syötä kirjainmerkki'; nameEl.style.color = '#b91c1c'; }
    else if (OPERATOR_CODES[code]) { nameEl.textContent = `${code} – ${OPERATOR_CODES[code]}`; nameEl.style.color = '#15803d'; }
    else { nameEl.textContent = `${code} (Kirjainmerkki OK)`; nameEl.style.color = '#0f172a'; }
}

function checkModalCellTol(min, max, input) {
    if (input.value === '') { input.className = 'm-input'; return; }
    const num = parseFloat(input.value);
    input.className = (num >= min && num <= max) ? 'm-input valid' : 'm-input invalid';
}

function toggleModalSortingFields(isChecked) {
    const box = document.getElementById('modal-sorting-details');
    box.style.display = isChecked ? 'flex' : 'none';
    if (isChecked) document.getElementById('modal-sorting-qty').focus();
}

function selectModalBool(idx, val) {
    const hiddenInput = document.getElementById(`modal-mval-${idx}`);
    const btnYes = document.getElementById(`modal-bool-yes-${idx}`);
    const btnNo = document.getElementById(`modal-bool-no-${idx}`);
    hiddenInput.value = String(val);

    btnYes.style.background = val === 1 ? '#15803d' : '#ffffff';
    btnYes.style.color = val === 1 ? '#ffffff' : '#475569';
    btnYes.style.borderColor = val === 1 ? '#166534' : '#cbd5e1';

    btnNo.style.background = val === 0 ? '#b91c1c' : '#ffffff';
    btnNo.style.color = val === 0 ? '#ffffff' : '#475569';
    btnNo.style.borderColor = val === 0 ? '#991b1b' : '#cbd5e1';
}

function openMeasureModal(historyRowIndex) {
    if (!currentWorkOrder) return;
    const isEdit = historyRowIndex !== null && historyRowIndex !== undefined;
    const row = isEdit ? currentHistoryRows[historyRowIndex] : null;
    editingRowId = row ? row.id : null;
    const stageLabel = getStageLabel(currentStageKey);

    document.getElementById('modal-title').textContent = isEdit
        ? `Muokkaa kirjausta (${stageLabel})`
        : `Uusi kirjaus – ${stageLabel}`;

    document.getElementById('modal-wo-info').textContent = `${currentWorkOrder.work_order_id} | ${currentWorkOrder.product_code} | ${stageLabel}`;
    document.getElementById('modal-machine-select').value = (row ? row.machine_id : currentWorkOrder.machine_id) || 'B1';

    const initInput = document.getElementById('modal-initials');
    initInput.value = (isEdit && row.operator_name) ? formatOperatorInitials(row.operator_name) : '';
    handleInitialsInput(initInput);

    const listDiv = document.getElementById('modal-measures-list');
    listDiv.innerHTML = '';
    if (currentSpecs.length === 0) {
        listDiv.innerHTML = `<div style="color:#b45309; font-size:0.8rem; background:#fef3c7; padding:8px; border-radius:2px;">Tälle työvaiheelle ei ole vielä määritelty mittoja/kuittauksia. Voit silti kirjata kuittauksen tai lisätä kohteet <em>Tarkastussuunnitelmat</em>-ohjelmasta.</div>`;
    }
    currentSpecs.forEach((s, idx) => {
        const existing = row && row.measurements ? row.measurements.find(m => m.name === s.measure_name) : null;
        const card = document.createElement('div');
        card.className = 'measure-card';

        if (isCheckSpec(s)) {
            card.innerHTML = `<div class="measure-card-head"><strong style="font-size:0.88rem; color:#0f172a;">${escapeHtml(s.measure_name)}</strong><span style="font-size:0.74rem; color:#475569;">Kuittausvaatimus</span></div>` +
                `<input type="hidden" id="modal-mval-${idx}" value="">` +
                `<div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px; margin-top:4px;">` +
                `<button type="button" id="modal-bool-yes-${idx}" class="btn" style="padding:8px; font-weight:700; font-size:0.85rem;" onclick="selectModalBool(${idx}, 1)">✓ KYLLÄ (OK)</button>` +
                `<button type="button" id="modal-bool-no-${idx}" class="btn" style="padding:8px; font-weight:700; font-size:0.85rem;" onclick="selectModalBool(${idx}, 0)">✕ EI (Poikkeama)</button></div>`;
            listDiv.appendChild(card);
            if (existing) selectModalBool(idx, Number(existing.value) === 1 || existing.ok ? 1 : 0);
        } else {
            const min = (Number(s.nominal_value) + Number(s.tol_minus)).toFixed(3);
            const max = (Number(s.nominal_value) + Number(s.tol_plus)).toFixed(3);
            card.innerHTML = `<div class="measure-card-head"><strong style="font-size:0.88rem; color:#0f172a;">${escapeHtml(s.measure_name)}</strong><span style="font-family:Consolas,monospace; font-size:0.76rem; color:#475569;">Nimellis: <b>${s.nominal_value}</b> (${min} .. ${max} ${escapeHtml(s.unit)})</span></div>` +
                `<input type="number" step="0.001" id="modal-mval-${idx}" class="m-input" placeholder="${s.nominal_value}" value="${existing ? existing.value : ''}" oninput="checkModalCellTol(${min}, ${max}, this)">`;
            listDiv.appendChild(card);
            if (existing) checkModalCellTol(Number(min), Number(max), card.querySelector('input'));
        }
    });

    document.getElementById('modal-notes').value = row && row.notes ? row.notes : '';
    const sortChk = document.getElementById('modal-sorting-chk');
    sortChk.checked = Boolean(row && row.needs_sorting);
    toggleModalSortingFields(sortChk.checked);
    document.getElementById('modal-sorting-scope').value = (row && row.sorting_scope) ? row.sorting_scope : 'ESTIMATED';
    document.getElementById('modal-sorting-qty').value = (row && row.sorting_qty) ? row.sorting_qty : '';
    document.getElementById('modal-sorting-instruction').value = (row && row.sorting_instruction) ? row.sorting_instruction : '';
    document.getElementById('modal-edit-warning').textContent = isEdit ? 'Muokkaustila: Tallennus päivittää valitun rivin.' : '';

    const saveBtn = document.getElementById('modal-save-btn');
    saveBtn.disabled = false;
    saveBtn.textContent = isEdit ? 'TALLENNA MUUTOKSET' : 'TALLENNA MITTAUS';

    activeGuideIndex = 0;
    renderGuideTabs();
    renderGuideViewer();
    document.getElementById('measure-modal').classList.add('open');
    setTimeout(() => initInput.focus(), 50);
}

function closeMeasureModal() {
    document.getElementById('measure-modal').classList.remove('open');
    editingRowId = null;
}

document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.getElementById('measure-modal').classList.contains('open')) closeMeasureModal();
});
async function saveModalInspection() {
    if (!currentWorkOrder) return;

    const code = document.getElementById('modal-initials').value.trim().toUpperCase();
    if (!code || code.length < 2) {
        alert('Syötä kirjaajan kirjainmerkki (vähintään 2 kirjainta) ennen tallennusta!');
        document.getElementById('modal-initials').focus();
        return;
    }

    let allValid = true;
    let measuredData = [];

    for (let i = 0; i < currentSpecs.length; i++) {
        const s = currentSpecs[i];
        const valStr = document.getElementById(`modal-mval-${i}`).value;

        if (isCheckSpec(s)) {
            if (valStr === '') {
                alert(`Kuittaa tarkastuskohta (Kyllä / Ei): ${s.measure_name}`);
                return;
            }
            const val = parseInt(valStr, 10);
            const ok = (val === 1);
            if (!ok) allValid = false;
            measuredData.push({ name: s.measure_name, value: val, unit: s.unit, ok: ok });
        } else {
            if (valStr === '') {
                alert(`Täytä mitta-arvo: ${s.measure_name}`);
                document.getElementById(`modal-mval-${i}`).focus();
                return;
            }
            const val = parseFloat(valStr);
            const min = Number(s.nominal_value) + Number(s.tol_minus);
            const max = Number(s.nominal_value) + Number(s.tol_plus);
            const ok = (val >= min && val <= max);
            if (!ok) allValid = false;
            measuredData.push({ name: s.measure_name, value: val, unit: s.unit, ok: ok });
        }
    }

    const needsSorting = document.getElementById('modal-sorting-chk').checked;
    const btn = document.getElementById('modal-save-btn');
    btn.disabled = true;
    btn.textContent = 'Tallennetaan...';

    const payload = {
        work_order_id: currentWorkOrder.work_order_id,
        product_code: currentWorkOrder.product_code,
        machine_id: document.getElementById('modal-machine-select').value,
        operator_name: code,
        inspection_type: currentStageKey,
        is_passed: allValid,
        measurements: measuredData,
        notes: document.getElementById('modal-notes').value.trim() || null,
        needs_sorting: needsSorting,
        sorting_qty: needsSorting ? (parseInt(document.getElementById('modal-sorting-qty').value) || 0) : 0,
        sorting_scope: needsSorting ? document.getElementById('modal-sorting-scope').value : null,
        sorting_instruction: needsSorting ? (document.getElementById('modal-sorting-instruction').value.trim() || null) : null,
        sorting_status: needsSorting ? 'OPEN' : null
    };

    try {
        if (editingRowId !== null) {
            await sbFetch('inspections?id=eq.' + encodeURIComponent(editingRowId), {
                method: 'PATCH',
                headers: { 'Prefer': 'return=minimal' },
                body: JSON.stringify(payload)
            });
        } else {
            const inserted = await sbFetch('inspections', {
                method: 'POST',
                headers: { 'Prefer': 'return=representation' },
                body: JSON.stringify(payload)
            });
            if (needsSorting && inserted && inserted[0]) {
                const caseNo = formatCaseNumber(inserted[0].id);
                alert(`EROTTELUSIGNAALI TALLENNETTU!\n\nKirjoita lavalappuun tapausnumero:\n👉  ${caseNo}\n\nErottelupiste löytää tällä numerolla tarkat ohjeet.`);
            }
        }

        closeMeasureModal();
        loadWorkOrderHistory(currentHistoryMode);
        loadSortingSignals(currentSortingMode);
    } catch (err) {
        alert('Virhe tallennuksessa: ' + err.message);
        btn.disabled = false;
        btn.textContent = editingRowId !== null ? 'TALLENNA MUUTOKSET' : 'TALLENNA MITTAUS';
    }
}
let selectedSearchGroups = new Set();

function updateSearchGroupButtons() {
    const isAll = selectedSearchGroups.size === 0;
    document.querySelectorAll('#search-group-btns button').forEach(b => {
        const g = b.getAttribute('data-group');
        const active = (g === 'ALL' && isAll) || (g !== 'ALL' && selectedSearchGroups.has(g));
        b.style.background = active ? '#1e293b' : 'transparent';
        b.style.color = active ? '#ffffff' : '#475569';
    });
}

function setSearchMachineGroup(group, btn) {
    if (group === 'ALL') selectedSearchGroups.clear();
    else if (selectedSearchGroups.has(group)) selectedSearchGroups.delete(group);
    else selectedSearchGroups.add(group);
    updateSearchGroupButtons();
    searchDatabase();
}

function resetSearchFilters() {
    document.getElementById('search-query').value = '';
    selectedSearchGroups.clear();
    updateSearchGroupButtons();
    searchDatabase();
}

function formatStageBadge(rawType) {
    if (!rawType || rawType === 'PRODUCTION' || rawType === 'Sarjatarkastus') return 'Tuotanto';
    if (rawType === 'AQL') return '📊 AQL-otanta';
    const def = STAGE_DEFS.find(s => s.key === rawType);
    return def ? def.short : rawType;
}

async function searchDatabase() {
    const tbody = document.getElementById('results-body');
    const q = document.getElementById('search-query').value.trim();
    tbody.innerHTML = '<tr><td colspan="9">Haetaan tietokannasta...</td></tr>';

    try {
        let path = 'inspections?select=*&order=created_at.desc&limit=50';
        const andParts = [];

        if (selectedSearchGroups.size > 0) {
            const groupConds = Array.from(selectedSearchGroups).map(g => `machine_id.ilike.${g}*`).join(',');
            andParts.push(`or(${groupConds})`);
        }
        if (q) {
            const safeQ = q.replace(/[(),*]/g, '');
            andParts.push(`or(work_order_id.ilike.*${safeQ}*,product_code.ilike.*${safeQ}*,machine_id.ilike.*${safeQ}*,operator_name.ilike.*${safeQ}*)`);
        }
        if (andParts.length > 0) path += '&and=' + encodeURIComponent(`(${andParts.join(',')})`);

        const data = await sbFetch(path);
        if (!data || data.length === 0) {
            tbody.innerHTML = '<tr><td colspan="9">Ei hakutuloksia.</td></tr>';
            return;
        }

        tbody.innerHTML = data.map(row => {
            const dt = new Date(row.created_at).toLocaleString('fi-FI');
            const measuresStr = (row.measurements || []).map(m => {
                const displayVal = isCheckSpec(m) ? (Number(m.value) === 1 || m.ok ? '✓ KYLLÄ' : '✕ EI') : m.value;
                return `<span style="color:${m.ok ? '#15803d' : '#b91c1c'}">${escapeHtml(m.name)}: <b>${displayVal}</b></span>`;
            }).join('<br>');

            return `<tr>` +
                `<td>${dt}</td>` +
                `<td><b>${escapeHtml(row.work_order_id)}</b></td>` +
                `<td>${escapeHtml(row.product_code)}</td>` +
                `<td style="font-size:0.75rem; font-weight:600;">${escapeHtml(formatStageBadge(row.inspection_type))}</td>` +
                `<td>${escapeHtml(row.machine_id)}</td>` +
                `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(formatOperatorInitials(row.operator_name))}</td>` +
                `<td>${row.is_passed ? '<span style="color:#15803d; font-weight:700;">OK</span>' : '<span style="color:#b91c1c; font-weight:700;">POIKKEAMA</span>'}</td>` +
                `<td>${measuresStr}</td>` +
                `<td>${escapeHtml(row.notes) || '-'}</td>` +
            `</tr>`;
        }).join('');
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="9" style="color:var(--err)">Virhe haussa: ${escapeHtml(err.message)}</td></tr>`;
    }
}

let selectedReportGroups = new Set();

function toggleReportGroup(group) {
    if (group === 'ALL') selectedReportGroups.clear();
    else if (selectedReportGroups.has(group)) selectedReportGroups.delete(group);
    else selectedReportGroups.add(group);

    const isAll = selectedReportGroups.size === 0;
    document.querySelectorAll('#report-group-btns button').forEach(b => {
        const g = b.getAttribute('data-group');
        const active = (g === 'ALL' && isAll) || (g !== 'ALL' && selectedReportGroups.has(g));
        b.style.background = active ? '#1e293b' : 'transparent';
        b.style.color = active ? '#ffffff' : '#475569';
    });
    loadManagerReport();
}

let acknowledgedReportAlerts = JSON.parse(localStorage.getItem('qc_ack_alerts') || '{}');

function toggleReportAck(woId) {
    if (acknowledgedReportAlerts[woId]) {
        delete acknowledgedReportAlerts[woId];
    } else {
        const raw = prompt('Anna käsittelijän kirjainmerkki (esim. AV):', '');
        if (!raw) return;
        const cleanCode = raw.replace(/[^a-zA-ZäöåÄÖÅ]/g, '').toUpperCase();
        if (cleanCode.length < 2) { alert('Syötä vähintään 2 kirjainta!'); return; }
        acknowledgedReportAlerts[woId] = {
            operator: cleanCode,
            time: new Date().toLocaleString('fi-FI', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        };
    }
    localStorage.setItem('qc_ack_alerts', JSON.stringify(acknowledgedReportAlerts));
    loadManagerReport();
}

async function loadManagerReport() {
    const tbody = document.getElementById('report-body');
    const ackCard = document.getElementById('report-ack-card');
    const ackBody = document.getElementById('report-ack-body');
    const ackCount = document.getElementById('ack-count');
    const onlyAlerts = document.getElementById('only-alerts-chk').checked;

    tbody.innerHTML = '<tr><td colspan="9" style="color:var(--text-muted);">Lasketaan raporttia ERP- ja mittauskannasta...</td></tr>';

    try {
        const [orders, shiftLogs, inspections, allSpecs] = await Promise.all([
            sbFetch('work_orders?select=*'),
            sbFetch('erp_shift_logs?select=*'),
            sbFetch('inspections?select=*'),
            sbFetch('product_specs?is_aql=eq.true&select=*')
        ]);

        const activeRows = [];
        const ackRows = [];

        orders.forEach(wo => {
            if (selectedReportGroups.size > 0) {
                const mPrefix = (wo.machine_id || '').trim().toUpperCase().charAt(0);
                if (!selectedReportGroups.has(mPrefix)) return;
            }

            const logs = (shiftLogs || []).filter(l => l.work_order_id === wo.work_order_id);
            if (logs.length === 0) return;

            const goodQty = logs.reduce((sum, l) => sum + Number(l.qty_good || 0), 0);
            const scrapQty = logs.reduce((sum, l) => sum + Number(l.qty_scrap || 0), 0);
            const totalProduced = goodQty + scrapQty;

            const rev = allRevisionsMap[wo.product_code];
            const interval = Number((rev && rev.check_interval_pcs) || wo.check_interval_pcs || 20);
            const requiredChecks = Math.max(1, Math.ceil(totalProduced / interval));

            const woChecks = (inspections || []).filter(i => i.work_order_id === wo.work_order_id && i.inspection_type !== 'AQL');
            const actualChecks = woChecks.length;
            const openSortings = (inspections || []).filter(i => i.work_order_id === wo.work_order_id && i.needs_sorting && i.sorting_status !== 'DONE');

            let alerts = [];
            let infoTags = [];

            if (!setupAttachments[wo.work_order_id]) alerts.push('Asetustarkastus puuttuu');

            const prodAqlSpecs = (allSpecs || []).filter(s => s.product_code === wo.product_code);
            if (prodAqlSpecs.length > 0) {
                const woAqls = (inspections || []).filter(i => i.work_order_id === wo.work_order_id && i.inspection_type === 'AQL');
                const batchSize = Number(wo.batch_size) || totalProduced || 50;

                prodAqlSpecs.forEach(spec => {
                    const plan = calculateAqlPlan(batchSize, spec.aql_level, spec.aql_value, spec.aql_fixed_qty);
                    let inspectedSum = 0;
                    let defectsSum = 0;

                    woAqls.forEach(row => {
                        const m = (row.measurements || []).find(item => item.spec_id === spec.id || item.measure_name === spec.measure_name);
                        if (m) {
                            inspectedSum += Number(m.shift_qty || 0);
                            defectsSum += Number(m.value || 0);
                        }
                    });

                    const isRejected = defectsSum >= plan.re;
                    const isDone = inspectedSum >= plan.sampleSize;
                    const batchNearlyDone = wo.batch_size && totalProduced >= Number(wo.batch_size) * 0.9;

                    if (isRejected) {
                        alerts.push(`AQL HYLÄTTY (${escapeHtml(spec.measure_name)}): ${defectsSum} virhettä (raja ${plan.re})`);
                    } else if (!isDone && batchNearlyDone) {
                        alerts.push(`AQL VAJAA (${escapeHtml(spec.measure_name)}): tarkastettu ${inspectedSum}/${plan.sampleSize} kpl vaikka erä lähes valmis!`);
                    } else if (isDone) {
                        infoTags.push(`<span style="color:#15803d; font-weight:700;">✓ AQL HYVÄKSYTTY (${inspectedSum}/${plan.sampleSize} kpl)</span>`);
                    } else {
                        infoTags.push(`<span style="color:#1d4ed8; font-weight:600;">📊 AQL kesken: ${inspectedSum}/${plan.sampleSize} kpl (virheet ${defectsSum}/${plan.ac})</span>`);
                    }
                });
            }

            openSortings.forEach(s => {
                const caseNo = formatCaseNumber(s.id);
                const who = formatOperatorInitials(s.operator_name);
                const qtyPart = s.sorting_qty ? `, ~${s.sorting_qty} kpl` : '';
                const reason = (s.sorting_instruction || s.notes || '').trim();
                alerts.push(`EROTTELU [${escapeHtml(caseNo)}] (${escapeHtml(who)}${qtyPart})${reason ? ': ' + escapeHtml(reason) : ''}`);
            });

            const hasAlert = alerts.length > 0;
            const ackInfo = acknowledgedReportAlerts[wo.work_order_id];
            const isAck = Boolean(ackInfo && hasAlert);
            const rowObj = { wo, goodQty, scrapQty, totalProduced, actualChecks, requiredChecks, alerts, infoTags, hasAlert, isAck, ackInfo };

            if (isAck) ackRows.push(rowObj);
            else {
                if (onlyAlerts && !hasAlert) return;
                activeRows.push(rowObj);
            }
        });

        const sortByMachine = (a, b) => (a.wo.machine_id || 'Z').localeCompare(b.wo.machine_id || 'Z', 'fi', { numeric: true });
        activeRows.sort(sortByMachine);
        ackRows.sort(sortByMachine);

        if (activeRows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="9" style="color:var(--text-muted);">Ei avoimia rivejä valitulla suodatuksella.</td></tr>';
        } else {
            tbody.innerHTML = activeRows.map(r => {
                const alertHtml = r.hasAlert ? `<div style="color:#b91c1c; font-weight:700;">${r.alerts.join('<br>')}</div>` : '';
                const infoHtml = r.infoTags.length > 0 ? `<div>${r.infoTags.join('<br>')}</div>` : '';
                const statusHtml = (alertHtml || infoHtml) ? (alertHtml + infoHtml) : `<span style="color:#64748b;">-</span>`;

                const actionHtml = r.hasAlert ? `<button class="btn" style="background:#15803d; color:#fff; border-color:#166534;" onclick="toggleReportAck('${escapeHtml(r.wo.work_order_id)}')">✓ Merkkaa käsitellyksi</button>` : `<span style="color:#94a3b8;">-</span>`;
                return `<tr style="${r.hasAlert ? 'background:#fef2f2;' : ''}">` +
                    `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(r.wo.machine_id || '-')}</td>` +
                    `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(r.wo.work_order_id)}</td>` +
                    `<td><strong>${escapeHtml(r.wo.product_code)}</strong> – ${escapeHtml(r.wo.product_name)}</td>` +
                    `<td style="text-align:right; font-family:Consolas,monospace;">${r.goodQty} kpl</td>` +
                    `<td style="text-align:right; font-family:Consolas,monospace; color:${r.scrapQty > 0 ? '#b91c1c' : '#475569'}; font-weight:${r.scrapQty > 0 ? '700' : '400'};">${r.scrapQty} kpl</td>` +
                    `<td style="text-align:right; font-family:Consolas,monospace; font-weight:700;">${r.totalProduced} kpl</td>` +
                    `<td style="text-align:center; font-family:Consolas,monospace; font-weight:700; color:#0f172a;">${r.actualChecks} / ${r.requiredChecks} kpl</td>` +
                    `<td>${statusHtml}</td>` +
                    `<td style="text-align:right;">${actionHtml}</td>` +
                `</tr>`;
            }).join('');
        }

        if (ackRows.length > 0) {
            ackCard.style.display = 'block';
            ackCount.textContent = ackRows.length;
            ackBody.innerHTML = ackRows.map(r =>
                `<tr style="background:#f1f5f9; color:#475569;">` +
                    `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(r.wo.machine_id || '-')}</td>` +
                    `<td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(r.wo.work_order_id)}</td>` +
                    `<td><strong>${escapeHtml(r.wo.product_code)}</strong> – ${escapeHtml(r.wo.product_name)}</td>` +
                    `<td style="text-align:right; font-family:Consolas,monospace;">${r.goodQty} kpl</td>` +
                    `<td style="text-align:right; font-family:Consolas,monospace;">${r.scrapQty} kpl</td>` +
                    `<td style="text-align:right; font-family:Consolas,monospace;">${r.totalProduced} kpl</td>` +
                    `<td style="text-align:center; font-family:Consolas,monospace;">${r.actualChecks} / ${r.requiredChecks} kpl</td>` +
                    `<td>${r.alerts.join('<br>')}</td>` +
                    `<td style="text-align:right;"><div style="font-size:0.7rem; color:#15803d; font-weight:700; margin-bottom:2px;">✓ ${escapeHtml(r.ackInfo.operator || '?')} (${escapeHtml(r.ackInfo.time)})</div><button class="btn-edit" onclick="toggleReportAck('${escapeHtml(r.wo.work_order_id)}')">Palauta</button></td>` +
                `</tr>`
            ).join('');
        } else {
            ackCard.style.display = 'none';
        }
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="9" style="color:#b91c1c;">Virhe raportin laskennassa: ${escapeHtml(err.message)}</td></tr>`;
    }
}

