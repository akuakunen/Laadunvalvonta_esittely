function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[m]));
}

function formatOperatorInitials(raw) {
    if (!raw) return '-';
    const s = String(raw).trim();
    const firstWord = s.split(' ')[0].replace(/[^a-zA-ZäöåÄÖÅ]/g, '');
    if (firstWord.length >= 2 && firstWord.length <= 4 && firstWord === firstWord.toUpperCase()) {
        return firstWord;
    }
    const words = s.replace(/\(.*?\)/g, '').trim().split(/\s+/);
    if (words.length >= 2) {
        return (words[0][0] + words[1][0]).toUpperCase();
    }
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
let currentSpecs = [];
let currentHistoryMode = 'wo';
let currentHistoryRows = [];
let allActiveOrders = [];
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

async function loadActiveWorkOrders() {
    const listDiv = document.getElementById('active-jobs-list');
    try {
        const rows = await sbFetch('work_orders?status=eq.ACTIVE&select=*');
        allActiveOrders = (rows || []).sort((a, b) => {
            const mA = a.machine_id || 'Z999';
            const mB = b.machine_id || 'Z999';
            return mA.localeCompare(mB, 'fi', { numeric: true });
        });
        document.getElementById('active-count').textContent = allActiveOrders.length;
        renderActiveOrders(allActiveOrders);
    } catch (err) {
        listDiv.innerHTML = `<tr><td colspan="7" style="color:var(--err)">Virhe ladattaessa töitä: ${escapeHtml(err.message)}</td></tr>`;
    }
}

function setMachineGroup(group, btn) {
    if (group === 'ALL') {
        selectedMachineGroups.clear();
    } else {
        if (selectedMachineGroups.has(group)) {
            selectedMachineGroups.delete(group);
        } else {
            selectedMachineGroups.add(group);
        }
    }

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
        const mId = (wo.machine_id || '').trim().toUpperCase();
        if (selectedMachineGroups.size > 0 && !selectedMachineGroups.has(mId.charAt(0))) return false;
        if (!q) return true;
        return mId.includes(q) ||
            (wo.work_order_id && wo.work_order_id.toUpperCase().includes(q)) ||
            (wo.product_code && wo.product_code.toUpperCase().includes(q)) ||
            (wo.product_name && wo.product_name.toUpperCase().includes(q));
    });
    document.getElementById('active-count').textContent = filtered.length;
    renderActiveOrders(filtered);
}

function renderActiveOrders(list) {
    const tbody = document.getElementById('active-jobs-list');
    if (!list || list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="color:var(--text-muted);">Ei hakua vastaavia ajossa olevia työmääräimiä.</td></tr>';
        return;
    }
    tbody.innerHTML = '';
    list.forEach(wo => {
        const tr = document.createElement('tr');
        tr.style.cursor = 'pointer';
        tr.innerHTML = `
            <td style="font-family:Consolas,monospace; font-weight:700; color:#0f172a;">${escapeHtml(wo.machine_id || '-')}</td>
            <td style="font-family:Consolas,monospace; font-weight:700; color:#0f172a;">${escapeHtml(wo.work_order_id)}</td>
            <td style="font-family:Consolas,monospace; font-weight:600; color:#1e293b;">${escapeHtml(wo.product_code)}</td>
            <td style="color:#0f172a;">${escapeHtml(wo.product_name)}</td>
            <td style="color:#475569;">${escapeHtml(wo.customer_name || '-')}</td>
            <td style="font-family:Consolas,monospace; color:#0f172a;">${wo.batch_size ? wo.batch_size + ' kpl' : '-'}</td>
            <td style="text-align:right; font-weight:600; color:#0f172a;">Avaa &raquo;</td>
        `;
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
    const cleanCode = code.trim().toUpperCase();

    setupAttachments[currentWorkOrder.work_order_id] = {
        operator: cleanCode,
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
    if (info.url) {
        window.open(info.url, '_blank');
    } else {
        alert(`Asetustarkastuksen liite (Demo):\n\nTiedosto: ${info.fileName}\nTarkastaja: ${info.operator}\nAika: ${info.time}\n\n(Tuotantoversiossa avaa skannatun piirustuksen/PDF:n verkkolevyltä.)`);
    }
}

async function updateClaimBar() {
    const bar = document.getElementById('claim-alert-bar');
    if (!currentWorkOrder) { bar.style.display = 'none'; return; }

    try {
        const claims = await sbFetch('erp_claims?product_code=eq.' + encodeURIComponent(currentWorkOrder.product_code) + '&order=claim_date.desc');
        if (claims && claims.length > 0) {
            const listHtml = claims.map(c => {
                const dt = new Date(c.claim_date).toLocaleDateString('fi-FI');
                return `<div>&bull; <strong>${escapeHtml(c.claim_number)} (${dt}):</strong> ${escapeHtml(c.description)}</div>`;
            }).join('');
            bar.innerHTML = `<div style="font-weight:700; margin-bottom:2px;">HUOMIO – TUOTTEELLA AIEMPIA REKLAMAATIOITA ERPISSÄ (${claims.length} kpl):</div>${listHtml}`;
            bar.style.display = 'block';
        } else {
            bar.style.display = 'none';
        }
    } catch (err) {
        bar.style.display = 'none';
    }
}

async function openWorkOrder(wo) {
    currentWorkOrder = wo;
    const mBadge = document.getElementById('header-machine-badge');
    mBadge.textContent = wo.machine_id || '-';
    mBadge.style.display = 'inline-block';
    document.title = `${wo.machine_id || 'QC'} | ${wo.work_order_id} – Koneistamo QC`;

    currentHistoryMode = 'wo';
    document.getElementById('view-start').classList.remove('active');
    document.getElementById('view-measure').classList.add('active');

    document.getElementById('erp-details').innerHTML = `
        <div><span>Työnumero</span><strong>${escapeHtml(wo.work_order_id)}</strong></div>
        <div><span>Kone (ERP)</span><strong>${escapeHtml(wo.machine_id || '-')}</strong></div>
        <div><span>Tuotekoodi</span><strong>${escapeHtml(wo.product_code)}</strong></div>
        <div><span>Nimike</span><strong>${escapeHtml(wo.product_name)}</strong></div>
        <div><span>Eräkoko</span><strong>${wo.batch_size || '-'} kpl</strong></div>
    `;

    updateSetupBar();
    updateClaimBar();

    const specs = await sbFetch('product_specs?product_code=eq.' + encodeURIComponent(wo.product_code) + '&select=*');
    currentSpecs = specs || [];

    let headHtml = `
        <tr>
            <th>Aika</th>
            <th>Työ / Kone</th>
    `;
        currentSpecs.forEach(s => {
        if (isCheckSpec(s)) {
            headHtml += `
                <th>
                    ${escapeHtml(s.measure_name)}
                    <span class="th-tol">Kuittaus (Kyllä / Ei)</span>
                </th>
            `;
        } else {
            const min = (Number(s.nominal_value) + Number(s.tol_minus)).toFixed(3);
            const max = (Number(s.nominal_value) + Number(s.tol_plus)).toFixed(3);
            headHtml += `
                <th>
                    ${escapeHtml(s.measure_name)}
                    <span class="th-tol">${s.nominal_value} (${min}..${max} ${escapeHtml(s.unit)})</span>
                </th>
            `;
        }
    });

    headHtml += `
            <th>Huomiot / Poikkeaman syy</th>
            <th style="width:120px;">Erotteluun</th>
            <th style="width:95px;">Tila</th>
            <th style="width:80px; text-align:center;">Kirjaaja</th>
            <th style="width:85px; text-align:right;">Toiminto</th>
        </tr>
    `;
    document.getElementById('sheet-head').innerHTML = headHtml;

    loadWorkOrderHistory('wo');
    loadSortingSignals('wo');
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

    try {
        let path = 'inspections?select=*&order=created_at.desc&limit=50';
        if (mode === 'wo') {
            tag.textContent = currentWorkOrder.work_order_id;
            path += '&work_order_id=eq.' + encodeURIComponent(currentWorkOrder.work_order_id);
        } else {
            tag.textContent = currentWorkOrder.product_code + ' (kaikki työt)';
            path += '&product_code=eq.' + encodeURIComponent(currentWorkOrder.product_code);
        }

        const rows = await sbFetch(path);
        currentHistoryRows = rows || [];

        if (currentHistoryRows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="${currentSpecs.length + 7}" style="color:#475569;">Ei vielä kirjattuja mittauksia. Klikkaa yläpuolelta "+ Kirjaa uusi mittaus".</td></tr>`;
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

            let cellsHtml = `
                <td>${dt}</td>
                <td><strong style="font-family:Consolas,monospace;">${escapeHtml(row.work_order_id)}</strong> &bull; <strong style="font-family:Consolas,monospace;">${escapeHtml(row.machine_id)}</strong></td>
            `;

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


            const noteHtml = row.notes
                ? `<span style="color:#b45309; font-weight:600;">${escapeHtml(row.notes)}</span>`
                : '<span style="color:#94a3b8;">-</span>';

            const sortHtml = row.needs_sorting
                ? `<span style="color:#b91c1c; font-weight:700;">~${row.sorting_qty || '?'} kpl</span>`
                : '<span style="color:#94a3b8;">-</span>';

            const statusText = row.is_passed
                ? `<span style="color:#15803d; font-weight:700;">OK</span>`
                : `<span style="color:#b91c1c; font-weight:700;">POIKKEAMA</span>`;

            cellsHtml += `
                <td>${noteHtml}</td>
                <td>${sortHtml}</td>
                <td>${statusText}</td>
                <td style="text-align:center; font-family:Consolas,monospace; font-weight:700; color:#0f172a;" title="${escapeHtml(row.operator_name || '')}">${escapeHtml(initials)}</td>
                <td style="text-align:right;"><button class="btn-edit" onclick="openMeasureModal(${rIdx})">Muokkaa</button></td>
            `;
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
    if (!panel || !currentSpecs || currentSpecs.length === 0) return;

    if (!currentHistoryRows || currentHistoryRows.length === 0) {
        panel.style.display = 'none';
        return;
    }

    panel.style.display = 'block';

    if (!selectedTrendMeasure || !currentSpecs.some(s => s.measure_name === selectedTrendMeasure)) {
        selectedTrendMeasure = currentSpecs[0].measure_name;
    }

    btnsDiv.innerHTML = '';
    currentSpecs.forEach(s => {
        const active = s.measure_name === selectedTrendMeasure;
        const btn = document.createElement('button');
        btn.className = 'btn';
        btn.textContent = s.measure_name;
        btn.style.background = active ? '#1e293b' : '#ffffff';
        btn.style.color = active ? '#ffffff' : '#0f172a';
        btn.onclick = () => { selectedTrendMeasure = s.measure_name; renderTrendPanel(); };
        btnsDiv.appendChild(btn);
    });

    const spec = currentSpecs.find(s => s.measure_name === selectedTrendMeasure);
    const nom = Number(spec.nominal_value);
    const minTol = nom + Number(spec.tol_minus);
    const maxTol = nom + Number(spec.tol_plus);

    const points = [...currentHistoryRows].reverse().map(row => {
        const m = (row.measurements || []).find(item => item.name === spec.measure_name);
        if (!m) return null;
        return {
            val: Number(m.value),
            ok: m.ok,
            dt: new Date(row.created_at).toLocaleString('fi-FI'),
            wo: row.work_order_id,
            op: formatOperatorInitials(row.operator_name)
        };
    }).filter(Boolean);

    if (points.length === 0) {
        statsDiv.innerHTML = '';
        chartBox.innerHTML = '<div style="padding:12px; color:#64748b;">Ei mittauspisteitä tälle mitalle.</div>';
        return;
    }

    const vals = points.map(p => p.val);
    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const avgVal = vals.reduce((a, b) => a + b, 0) / vals.length;
    const latestVal = vals[vals.length - 1];
    const diffFromNom = latestVal - nom;
    const diffSign = diffFromNom >= 0 ? '+' : '';

    statsDiv.innerHTML = `
        <span>Nimellis: <b>${nom.toFixed(3)}</b></span>
        <span>Keskiarvo: <b>${avgVal.toFixed(3)}</b></span>
        <span>Min / Max: <b>${minVal.toFixed(3)} .. ${maxVal.toFixed(3)}</b></span>
        <span>Viimeisin ero: <b style="color:${Math.abs(diffFromNom) > (maxTol - minTol) * 0.4 ? '#b45309' : '#0f172a'}">${diffSign}${diffFromNom.toFixed(3)} ${escapeHtml(spec.unit)}</b></span>
    `;

    const W = 900, H = 175, padL = 65, padR = 25, padT = 20, padB = 26;
    const allY = [...vals, minTol, maxTol];
    const dataMin = Math.min(...allY);
    const dataMax = Math.max(...allY);
    const marginY = (dataMax - dataMin) * 0.15 || 0.05;
    const yLow = dataMin - marginY;
    const yHigh = dataMax + marginY;

    const toY = v => padT + ((yHigh - v) / (yHigh - yLow)) * (H - padT - padB);
    const toX = idx => points.length === 1
        ? (padL + (W - padL - padR) / 2)
        : padL + (idx / (points.length - 1)) * (W - padL - padR);

    const yMaxLine = toY(maxTol), yMinLine = toY(minTol), yNomLine = toY(nom);
    const polyPoints = points.map((p, i) => `${toX(i).toFixed(1)},${toY(p.val).toFixed(1)}`).join(' ');

    const circlesHtml = points.map((p, i) => {
        const cx = toX(i).toFixed(1);
        const cy = toY(p.val).toFixed(1);
        const color = p.ok ? '#15803d' : '#b91c1c';
        return `<circle cx="${cx}" cy="${cy}" r="5" fill="${color}" stroke="#ffffff" stroke-width="1.5"><title>${p.dt} | Työ: ${p.wo} | Arvo: ${p.val} ${spec.unit} | Kirjaaja: ${p.op}</title></circle>`;
    }).join('');

    chartBox.innerHTML = `
        <svg viewBox="0 0 ${W} ${H}" style="width:100%; height:175px; display:block;">
            <rect x="${padL}" y="${yMaxLine}" width="${W - padL - padR}" height="${Math.max(1, yMinLine - yMaxLine)}" fill="#f0fdf4" opacity="0.7"/>
            <line x1="${padL}" y1="${yMaxLine}" x2="${W - padR}" y2="${yMaxLine}" stroke="#dc2626" stroke-width="1.5" stroke-dasharray="5,4"/>
            <text x="${padL - 6}" y="${yMaxLine + 4}" text-anchor="end" fill="#dc2626" font-size="10" font-family="Consolas,monospace" font-weight="bold">${maxTol.toFixed(3)}</text>
            <line x1="${padL}" y1="${yNomLine}" x2="${W - padR}" y2="${yNomLine}" stroke="#64748b" stroke-width="1" stroke-dasharray="2,3"/>
            <text x="${padL - 6}" y="${yNomLine + 4}" text-anchor="end" fill="#475569" font-size="10" font-family="Consolas,monospace">${nom.toFixed(3)}</text>
            <line x1="${padL}" y1="${yMinLine}" x2="${W - padR}" y2="${yMinLine}" stroke="#dc2626" stroke-width="1.5" stroke-dasharray="5,4"/>
            <text x="${padL - 6}" y="${yMinLine + 4}" text-anchor="end" fill="#dc2626" font-size="10" font-family="Consolas,monospace" font-weight="bold">${minTol.toFixed(3)}</text>
            <polyline fill="none" stroke="#1e293b" stroke-width="2" points="${polyPoints}"/>
            ${circlesHtml}
            <text x="${padL}" y="${H - 6}" fill="#64748b" font-size="10">${points[0].dt}</text>
            <text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="#64748b" font-size="10">${points[points.length - 1].dt} (${points.length} mittausta)</text>
        </svg>
    `;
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
            tr.innerHTML = `
                <td><span style="background:#991b1b; color:#ffffff; font-family:Consolas,monospace; font-weight:800; padding:3px 7px; border-radius:2px; font-size:0.82rem;">${escapeHtml(caseNo)}</span></td>
                <td>${dt}</td>
                <td><strong style="font-family:Consolas,monospace;">${escapeHtml(row.machine_id)}</strong> &bull; <strong style="font-family:Consolas,monospace;">${escapeHtml(row.work_order_id)}</strong><br><span style="font-size:0.74rem; color:#475569;">${escapeHtml(row.product_code)}</span></td>
                <td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(formatOperatorInitials(row.operator_name))}</td>
                <td>${scopeLabel}</td>
                <td style="font-family:Consolas,monospace; font-weight:700; color:#b91c1c;">${qtyText}</td>
                <td style="color:#0f172a;">${escapeHtml(instrText)}</td>
            `;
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
        viewer.innerHTML = `<img src="${g.url}" alt="${escapeHtml(g.title)}" style="max-width:100%; max-height:100%; object-fit:contain; box-shadow:0 4px 12px rgba(0,0,0,0.15);">`;
    } else {
        const specListHtml = currentSpecs.map((s, i) => {
            const min = (Number(s.nominal_value) + Number(s.tol_minus)).toFixed(3);
            const max = (Number(s.nominal_value) + Number(s.tol_plus)).toFixed(3);
            return `<li><strong>Mitta ${i + 1} (${escapeHtml(s.measure_name)}):</strong> ${s.nominal_value} ${escapeHtml(s.unit)} (rajat ${min} .. ${max})</li>`;
        }).join('');

        viewer.innerHTML = `
            <div style="background:#ffffff; border:1px solid #94a3b8; padding:1.5rem; max-width:560px; width:100%; border-radius:3px; box-shadow:0 2px 8px rgba(0,0,0,0.08);">
                <div style="font-size:0.75rem; font-weight:700; color:#475569; text-transform:uppercase; margin-bottom:4px;">Työpiirustus & Mittausohje (Demo)</div>
                <div style="font-size:1.1rem; font-weight:800; color:#0f172a; margin-bottom:12px; border-bottom:1px solid #cbd5e1; padding-bottom:6px;">${escapeHtml(currentWorkOrder.product_code)} – ${escapeHtml(currentWorkOrder.product_name)}</div>
                <svg viewBox="0 0 360 150" style="width:100%; background:#f8fafc; border:1px solid #cbd5e1; margin-bottom:12px;">
                    <rect x="80" y="35" width="200" height="80" fill="#e2e8f0" stroke="#0f172a" stroke-width="2"/>
                    <line x1="65" y1="75" x2="295" y2="75" stroke="#64748b" stroke-dasharray="6,4"/>
                    <line x1="80" y1="20" x2="280" y2="20" stroke="#b91c1c" stroke-width="1.5"/>
                    <text x="180" y="15" text-anchor="middle" fill="#b91c1c" font-size="11" font-weight="bold">MITTA 1</text>
                    <line x1="300" y1="35" x2="300" y2="115" stroke="#15803d" stroke-width="1.5"/>
                    <text x="330" y="79" text-anchor="middle" fill="#15803d" font-size="11" font-weight="bold">MITTA 2</text>
                </svg>
                <ul style="margin:0 0 12px 1.2rem; padding:0; font-size:0.84rem; line-height:1.6;">${specListHtml}</ul>
                <div style="font-size:0.76rem; color:#475569; background:#f1f5f9; padding:8px; border-radius:2px;">
                    Voit tuoda oman <strong>.pdf</strong>- tai <strong>.jpg/.png</strong>-ohjeen tähän näkymään oikean yläkulman <em>"+ Tuo ohje"</em> -napista.
                </div>
            </div>
        `;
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

    if (!code) {
        nameEl.textContent = 'Syötä kirjainmerkki';
        nameEl.style.color = '#b91c1c';
    } else if (OPERATOR_CODES[code]) {
        nameEl.textContent = `${code} – ${OPERATOR_CODES[code]}`;
        nameEl.style.color = '#15803d';
    } else {
        nameEl.textContent = `${code} (Kirjainmerkki OK)`;
        nameEl.style.color = '#0f172a';
    }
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

    if (val === 1) {
        btnYes.style.background = '#15803d';
        btnYes.style.color = '#ffffff';
        btnYes.style.borderColor = '#166534';
        btnNo.style.background = '#ffffff';
        btnNo.style.color = '#475569';
        btnNo.style.borderColor = '#cbd5e1';
    } else {
        btnNo.style.background = '#b91c1c';
        btnNo.style.color = '#ffffff';
        btnNo.style.borderColor = '#991b1b';
        btnYes.style.background = '#ffffff';
        btnYes.style.color = '#475569';
        btnYes.style.borderColor = '#cbd5e1';
    }
}

function openMeasureModal(historyRowIndex) {
    if (!currentWorkOrder) return;
    const isEdit = historyRowIndex !== null && historyRowIndex !== undefined;
    const row = isEdit ? currentHistoryRows[historyRowIndex] : null;
    editingRowId = row ? row.id : null;

    document.getElementById('modal-title').textContent = isEdit
        ? `Muokkaa mittausta (${new Date(row.created_at).toLocaleString('fi-FI')})`
        : `Uusi mittauskirjaus – ${currentWorkOrder.work_order_id}`;

    document.getElementById('modal-wo-info').textContent = `${currentWorkOrder.work_order_id} | ${currentWorkOrder.product_code}`;
    document.getElementById('modal-machine-select').value = (row ? row.machine_id : currentWorkOrder.machine_id) || 'B1';

    const initInput = document.getElementById('modal-initials');
    if (isEdit && row.operator_name) {
        initInput.value = formatOperatorInitials(row.operator_name);
        handleInitialsInput(initInput);
    } else {
        initInput.value = '';
        handleInitialsInput(initInput);
    }

    const listDiv = document.getElementById('modal-measures-list');
    listDiv.innerHTML = '';
    currentSpecs.forEach((s, idx) => {
        const existing = row && row.measurements ? row.measurements.find(m => m.name === s.measure_name) : null;
        const card = document.createElement('div');
        card.className = 'measure-card';

        if (isCheckSpec(s)) {
            card.innerHTML = `
                <div class="measure-card-head">
                    <strong style="font-size:0.88rem; color:#0f172a;">${escapeHtml(s.measure_name)}</strong>
                    <span style="font-size:0.74rem; color:#475569;">Kuittausvaatimus</span>
                </div>
                <input type="hidden" id="modal-mval-${idx}" value="">
                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px; margin-top:4px;">
                    <button type="button" id="modal-bool-yes-${idx}" class="btn" style="padding:8px; font-weight:700; font-size:0.85rem;" onclick="selectModalBool(${idx}, 1)">✓ KYLLÄ (OK)</button>
                    <button type="button" id="modal-bool-no-${idx}" class="btn" style="padding:8px; font-weight:700; font-size:0.85rem;" onclick="selectModalBool(${idx}, 0)">✕ EI (Poikkeama)</button>
                </div>
            `;
            listDiv.appendChild(card);
            if (existing) {
                selectModalBool(idx, Number(existing.value) === 1 || existing.ok ? 1 : 0);
            }
        } else {
            const min = (Number(s.nominal_value) + Number(s.tol_minus)).toFixed(3);
            const max = (Number(s.nominal_value) + Number(s.tol_plus)).toFixed(3);
            card.innerHTML = `
                <div class="measure-card-head">
                    <strong style="font-size:0.88rem; color:#0f172a;">${escapeHtml(s.measure_name)}</strong>
                    <span style="font-family:Consolas,monospace; font-size:0.76rem; color:#475569;">
                        Nimellis: <b>${s.nominal_value}</b> (${min} .. ${max} ${escapeHtml(s.unit)})
                    </span>
                </div>
                <input type="number" step="0.001" id="modal-mval-${idx}" class="m-input" placeholder="${s.nominal_value}"
                       value="${existing ? existing.value : ''}" oninput="checkModalCellTol(${min}, ${max}, this)">
            `;
            listDiv.appendChild(card);
            if (existing) {
                checkModalCellTol(Number(min), Number(max), card.querySelector('input'));
            }
        }
    });

    document.getElementById('modal-notes').value = row && row.notes ? row.notes : '';

    const sortChk = document.getElementById('modal-sorting-chk');
    sortChk.checked = Boolean(row && row.needs_sorting);
    toggleModalSortingFields(sortChk.checked);
    document.getElementById('modal-sorting-scope').value = (row && row.sorting_scope) ? row.sorting_scope : 'ESTIMATED';
    document.getElementById('modal-sorting-qty').value = (row && row.sorting_qty) ? row.sorting_qty : '';
    document.getElementById('modal-sorting-instruction').value = (row && row.sorting_instruction) ? row.sorting_instruction : '';

    document.getElementById('modal-edit-warning').textContent = isEdit
        ? 'Muokkaustila: Tallennus päivittää valitun mittausrivin.'
        : '';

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
    if (e.key === 'Escape' && document.getElementById('measure-modal').classList.contains('open')) {
        closeMeasureModal();
    }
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
        inspection_type: 'Sarjatarkastus',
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
    if (group === 'ALL') {
        selectedSearchGroups.clear();
    } else {
        if (selectedSearchGroups.has(group)) {
            selectedSearchGroups.delete(group);
        } else {
            selectedSearchGroups.add(group);
        }
    }
    updateSearchGroupButtons();
    searchDatabase();
}

function resetSearchFilters() {
    document.getElementById('search-query').value = '';
    selectedSearchGroups.clear();
    updateSearchGroupButtons();
    searchDatabase();
}

async function searchDatabase() {
    const tbody = document.getElementById('results-body');
    const q = document.getElementById('search-query').value.trim();
    tbody.innerHTML = '<tr><td colspan="8">Haetaan tietokannasta...</td></tr>';

    try {
        let path = 'inspections?select=*&order=created_at.desc&limit=50';
        const andParts = [];

        if (selectedSearchGroups.size > 0) {
            const groupConds = Array.from(selectedSearchGroups)
                .map(g => `machine_id.ilike.${g}*`)
                .join(',');
            andParts.push(`or(${groupConds})`);
        }

        if (q) {
            const safeQ = q.replace(/[(),*]/g, '');
            andParts.push(`or(work_order_id.ilike.*${safeQ}*,product_code.ilike.*${safeQ}*,machine_id.ilike.*${safeQ}*,operator_name.ilike.*${safeQ}*)`);
        }

        if (andParts.length > 0) {
            path += '&and=' + encodeURIComponent(`(${andParts.join(',')})`);
        }

        const data = await sbFetch(path);

        if (!data || data.length === 0) {
            tbody.innerHTML = '<tr><td colspan="8">Ei hakutuloksia.</td></tr>';
            return;
        }

        tbody.innerHTML = '';
        data.forEach(row => {
            const dt = new Date(row.created_at).toLocaleString('fi-FI');
            const measuresStr = (row.measurements || []).map(m => {
                const displayVal = isCheckSpec(m)
                    ? (Number(m.value) === 1 || m.ok ? '✓ KYLLÄ' : '✕ EI')
                    : m.value;
                return `<span style="color:${m.ok ? '#15803d' : '#b91c1c'}">${escapeHtml(m.name)}: <b>${displayVal}</b></span>`;
            }).join('<br>');

            tbody.innerHTML += `
                <tr>
                    <td>${dt}</td>
                    <td><b>${escapeHtml(row.work_order_id)}</b></td>
                    <td>${escapeHtml(row.product_code)}</td>
                    <td>${escapeHtml(row.machine_id)}</td>
                    <td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(formatOperatorInitials(row.operator_name))}</td>
                    <td>${row.is_passed ? '<span style="color:#15803d; font-weight:700;">OK</span>' : '<span style="color:#b91c1c; font-weight:700;">POIKKEAMA</span>'}</td>
                    <td>${measuresStr}</td>
                    <td>${escapeHtml(row.notes) || '-'}</td>
                </tr>
            `;
        });
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="8" style="color:var(--err)">Virhe haussa: ${escapeHtml(err.message)}</td></tr>`;
    }
}

let selectedReportGroups = new Set();

function toggleReportGroup(group) {
    if (group === 'ALL') {
        selectedReportGroups.clear();
    } else {
        if (selectedReportGroups.has(group)) {
            selectedReportGroups.delete(group);
        } else {
            selectedReportGroups.add(group);
        }
    }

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
        if (cleanCode.length < 2) {
            alert('Syötä vähintään 2 kirjainta!');
            return;
        }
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
        const [orders, shiftLogs, inspections] = await Promise.all([
            sbFetch('work_orders?select=*'),
            sbFetch('erp_shift_logs?select=*'),
            sbFetch('inspections?select=*')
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

            const interval = Number(wo.check_interval_pcs || 20);
            const requiredChecks = Math.max(1, Math.ceil(totalProduced / interval));

            const woChecks = (inspections || []).filter(i => i.work_order_id === wo.work_order_id);
            const actualChecks = woChecks.length;
            const openSortings = woChecks.filter(i => i.needs_sorting && i.sorting_status !== 'DONE');

            let alerts = [];
            if (!setupAttachments[wo.work_order_id]) {
                alerts.push('Asetustarkastus puuttuu');
            }
            openSortings.forEach(s => {
                const caseNo = formatCaseNumber(s.id);
                const who = formatOperatorInitials(s.operator_name);
                const qtyPart = s.sorting_qty ? `, ~${s.sorting_qty} kpl` : '';
                const reason = (s.sorting_instruction || s.notes || '').trim();
                const reasonPart = reason ? `: ${escapeHtml(reason)}` : '';
                alerts.push(`EROTTELU [${escapeHtml(caseNo)}] (${escapeHtml(who)}${qtyPart})${reasonPart}`);
            });

            const hasAlert = alerts.length > 0;
            const ackInfo = acknowledgedReportAlerts[wo.work_order_id];
            const isAck = Boolean(ackInfo && hasAlert);

            const rowObj = {
                wo, goodQty, scrapQty, totalProduced, actualChecks, requiredChecks, alerts, hasAlert, isAck, ackInfo
            };

            if (isAck) {
                ackRows.push(rowObj);
            } else {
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
            tbody.innerHTML = '';
            activeRows.forEach(r => {
                const statusHtml = r.hasAlert
                    ? `<span style="color:#b91c1c; font-weight:700;">${r.alerts.join('<br>')}</span>`
                    : `<span style="color:#64748b;">-</span>`;

                const actionHtml = r.hasAlert
                    ? `<button class="btn" style="background:#15803d; color:#fff; border-color:#166534;" onclick="toggleReportAck('${escapeHtml(r.wo.work_order_id)}')">✓ Merkkaa käsitellyksi</button>`
                    : `<span style="color:#94a3b8;">-</span>`;

                tbody.innerHTML += `
                    <tr style="${r.hasAlert ? 'background:#fef2f2;' : ''}">
                        <td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(r.wo.machine_id || '-')}</td>
                        <td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(r.wo.work_order_id)}</td>
                        <td><strong>${escapeHtml(r.wo.product_code)}</strong> – ${escapeHtml(r.wo.product_name)}</td>
                        <td style="text-align:right; font-family:Consolas,monospace;">${r.goodQty} kpl</td>
                        <td style="text-align:right; font-family:Consolas,monospace; color:${r.scrapQty > 0 ? '#b91c1c' : '#475569'}; font-weight:${r.scrapQty > 0 ? '700' : '400'};">${r.scrapQty} kpl</td>
                        <td style="text-align:right; font-family:Consolas,monospace; font-weight:700;">${r.totalProduced} kpl</td>
                        <td style="text-align:center; font-family:Consolas,monospace; font-weight:700; color:#0f172a;">${r.actualChecks} / ${r.requiredChecks} kpl</td>
                        <td>${statusHtml}</td>
                        <td style="text-align:right;">${actionHtml}</td>
                    </tr>
                `;
            });
        }

        if (ackRows.length > 0) {
            ackCard.style.display = 'block';
            ackCount.textContent = ackRows.length;
            ackBody.innerHTML = '';
            ackRows.forEach(r => {
                ackBody.innerHTML += `
                    <tr style="background:#f1f5f9; color:#475569;">
                        <td style="font-family:Consolas,monospace; font-weight:700; color:#475569;">${escapeHtml(r.wo.machine_id || '-')}</td>
                        <td style="font-family:Consolas,monospace; font-weight:700; color:#475569;">${escapeHtml(r.wo.work_order_id)}</td>
                        <td style="color:#475569;"><strong>${escapeHtml(r.wo.product_code)}</strong> – ${escapeHtml(r.wo.product_name)}</td>
                        <td style="text-align:right; font-family:Consolas,monospace; color:#475569;">${r.goodQty} kpl</td>
                        <td style="text-align:right; font-family:Consolas,monospace; color:#475569;">${r.scrapQty} kpl</td>
                        <td style="text-align:right; font-family:Consolas,monospace; color:#475569;">${r.totalProduced} kpl</td>
                        <td style="text-align:center; font-family:Consolas,monospace; color:#475569;">${r.actualChecks} / ${r.requiredChecks} kpl</td>
                        <td style="color:#475569;">${r.alerts.join('<br>')}</td>
                        <td style="text-align:right;">
                            <div style="font-size:0.7rem; color:#15803d; font-weight:700; margin-bottom:2px;">✓ ${escapeHtml(r.ackInfo.operator || '?')} (${escapeHtml(r.ackInfo.time)})</div>
                            <button class="btn-edit" onclick="toggleReportAck('${escapeHtml(r.wo.work_order_id)}')">Palauta</button>
                        </td>
                    </tr>
                `;
            });
        } else {
            ackCard.style.display = 'none';
        }
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="9" style="color:#b91c1c;">Virhe raportin laskennassa: ${escapeHtml(err.message)}</td></tr>`;
    }
}




