let selectedSearchGroups = new Set();
let selectedReportGroups = new Set();
let acknowledgedReportAlerts = JSON.parse(localStorage.getItem('qc_ack_alerts') || '{}');
let aqlTrackingCache = {};

function switchReportSubTab(tab, btn) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('#subtab-report, #subtab-aql, #subtab-search').forEach(b => b.classList.remove('active'));
    document.getElementById('view-' + tab).classList.add('active');
    btn.classList.add('active');
    if (tab === 'search') searchDatabase();
    if (tab === 'report') loadManagerReport();
    if (tab === 'aql') loadAqlTracking();
}

function updateSearchGroupButtons() {
    const isAll = selectedSearchGroups.size === 0;
    document.querySelectorAll('#search-group-btns button').forEach(b => {
        const g = b.getAttribute('data-group');
        const active = (g === 'ALL' && isAll) || (g !== 'ALL' && selectedSearchGroups.has(g));
        b.style.background = active ? '#1e293b' : 'transparent';
        b.style.color = active ? '#ffffff' : '#475569';
    });
}

function setSearchMachineGroup(group) {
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
    if (rawType === 'AQL') return 'AQL-otanta';
    const def = STAGE_DEFS.find(s => s.key === rawType);
    return def ? def.short : rawType;
}

async function searchDatabase() {
    const tbody = document.getElementById('results-body');
    const q = document.getElementById('search-query').value.trim();
    tbody.innerHTML = '<tr><td colspan="9">Haetaan tietokannasta...</td></tr>';

    try {
        let path = 'inspections?select=*&order=created_at.desc&limit=80';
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
        const [orders, shiftLogs, inspections, allSpecs, revs] = await Promise.all([
            sbFetch('work_orders?select=*'),
            sbFetch('erp_shift_logs?select=*'),
            sbFetch('inspections?select=*'),
            sbFetch('product_specs?is_aql=eq.true&select=*'),
            sbFetch('product_revisions?select=*')
        ]);

        const revMap = {};
        (revs || []).forEach(r => revMap[r.product_code] = r);

        const activeRows = [];
        const ackRows = [];

        (orders || []).forEach(wo => {
            if (selectedReportGroups.size > 0) {
                const mPrefix = (wo.machine_id || '').trim().toUpperCase().charAt(0);
                if (!selectedReportGroups.has(mPrefix)) return;
            }

            const logs = (shiftLogs || []).filter(l => l.work_order_id === wo.work_order_id);
            if (logs.length === 0) return;

            const goodQty = logs.reduce((sum, l) => sum + Number(l.qty_good || 0), 0);
            const scrapQty = logs.reduce((sum, l) => sum + Number(l.qty_scrap || 0), 0);
            const totalProduced = goodQty + scrapQty;

            const rev = revMap[wo.product_code];
            const interval = Number((rev && rev.check_interval_pcs) || wo.check_interval_pcs || 20);
            const requiredChecks = Math.max(1, Math.ceil(totalProduced / interval));

            const woChecks = (inspections || []).filter(i => i.work_order_id === wo.work_order_id && i.inspection_type !== 'AQL');
            const actualChecks = woChecks.length;
            const openSortings = (inspections || []).filter(i => i.work_order_id === wo.work_order_id && i.needs_sorting && i.sorting_status !== 'DONE');

            let alerts = [];
            let infoTags = [];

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
                        alerts.push(`AQL VAJAA (${escapeHtml(spec.measure_name)}): tarkastettu ${inspectedSum}/${plan.sampleSize} kpl`);
                    } else if (isDone) {
                        infoTags.push(`<span style="color:#15803d; font-weight:700;">✓ AQL HYVÄKSYTTY (${inspectedSum}/${plan.sampleSize} kpl)</span>`);
                    } else {
                        infoTags.push(`<span style="color:#1d4ed8; font-weight:600;">AQL kesken: ${inspectedSum}/${plan.sampleSize} kpl (virheet ${defectsSum}/${plan.ac})</span>`);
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

async function loadAqlTracking() {
    const tbody = document.getElementById('aql-tracking-body');
    const onlyOpen = document.getElementById('aql-only-open-chk').checked;
    tbody.innerHTML = '<tr><td colspan="9" style="color:var(--text-muted);">Ladataan AQL-seurantaa...</td></tr>';

    try {
        const [orders, aqlSpecs, aqlInspections] = await Promise.all([
            sbFetch('work_orders?select=*'),
            sbFetch('product_specs?is_aql=eq.true&select=*'),
            sbFetch('inspections?inspection_type=eq.AQL&select=*&order=created_at.desc')
        ]);

        const rows = [];
        aqlTrackingCache = {};

        (orders || []).forEach(wo => {
            const prodSpecs = (aqlSpecs || []).filter(s => s.product_code === wo.product_code);
            const woAqls = (aqlInspections || []).filter(i => i.work_order_id === wo.work_order_id);

            if (prodSpecs.length === 0 && woAqls.length === 0) return;

            const specsToEvaluate = prodSpecs.length > 0
                ? prodSpecs
                : [{ id: 'adhoc-aql', measure_name: 'Vapaa AQL-otantatarkastus', aql_level: 'II', aql_value: '1.0' }];

            const batchSize = Number(wo.batch_size) || 50;

            specsToEvaluate.forEach(spec => {
                const plan = calculateAqlPlan(batchSize, spec.aql_level, spec.aql_value, spec.aql_fixed_qty);
                let inspectedSum = 0;
                let defectsSum = 0;
                const matchingLogs = [];

                woAqls.forEach(log => {
                    const m = (log.measurements || []).find(item => item.spec_id === spec.id || item.measure_name === spec.measure_name);
                    if (m) {
                        inspectedSum += Number(m.shift_qty || 0);
                        defectsSum += Number(m.value || 0);
                        matchingLogs.push({ log, m });
                    }
                });

                const isRejected = defectsSum >= plan.re;
                const isCompleted = inspectedSum >= plan.sampleSize;

                if (onlyOpen && isCompleted && !isRejected) return;
                if (wo.status !== 'ACTIVE' && matchingLogs.length === 0) return;

                const rowKey = `${wo.work_order_id}__${spec.id}`;
                aqlTrackingCache[rowKey] = matchingLogs;

                rows.push({
                    rowKey,
                    wo,
                    spec,
                    plan,
                    batchSize,
                    inspectedSum,
                    defectsSum,
                    isRejected,
                    isCompleted,
                    lastLog: matchingLogs[0] ? matchingLogs[0].log : null
                });
            });
        });

        rows.sort((a, b) => {
            if (a.isRejected !== b.isRejected) return a.isRejected ? -1 : 1;
            if (a.isCompleted !== b.isCompleted) return a.isCompleted ? 1 : -1;
            return (a.wo.machine_id || 'Z').localeCompare(b.wo.machine_id || 'Z', 'fi', { numeric: true });
        });

        if (rows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="9" style="color:var(--text-muted);">Ei seurattavia AQL-eriä valitulla suodatuksella.</td></tr>';
            return;
        }

        tbody.innerHTML = rows.map(r => {
            const pct = Math.min(100, Math.round((r.inspectedSum / Math.max(1, r.plan.sampleSize)) * 100));
            const barColor = r.isRejected ? '#b91c1c' : (r.isCompleted ? '#15803d' : '#1e293b');

            let statusHtml = '<span style="background:#f1f5f9; color:#334155; border:1px solid #cbd5e1; padding:2px 6px; font-weight:700; border-radius:2px; font-size:0.72rem;">KESKEN</span>';
            if (r.isRejected) {
                statusHtml = '<span style="background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5; padding:2px 6px; font-weight:800; border-radius:2px; font-size:0.72rem;">✕ HYLÄTTY</span>';
            } else if (r.isCompleted) {
                statusHtml = '<span style="background:#dcfce7; color:#15803d; border:1px solid #86efac; padding:2px 6px; font-weight:800; border-radius:2px; font-size:0.72rem;">✓ HYVÄKSYTTY</span>';
            }

            const lastText = r.lastLog
                ? `${new Date(r.lastLog.created_at).toLocaleString('fi-FI', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} (<strong>${escapeHtml(formatOperatorInitials(r.lastLog.operator_name))}</strong>)`
                : '<span style="color:#94a3b8;">Ei vielä kirjauksia</span>';

            const detailsBtn = aqlTrackingCache[r.rowKey].length > 0
                ? `<button class="btn-edit" onclick="toggleAqlDetailsRow('${escapeHtml(r.rowKey)}')">Kirjaukset (${aqlTrackingCache[r.rowKey].length})</button>`
                : '<span style="color:#94a3b8;">-</span>';

            return `
                <tr style="${r.isRejected ? 'background:#fef2f2;' : ''}">
                    <td style="font-family:Consolas,monospace; font-weight:800;">${escapeHtml(r.wo.machine_id || '-')}</td>
                    <td style="font-family:Consolas,monospace; font-weight:700;">${escapeHtml(r.wo.work_order_id)}</td>
                    <td><strong>${escapeHtml(r.wo.product_code)}</strong><br><span style="font-size:0.74rem; color:#475569;">${escapeHtml(r.spec.measure_name)}</span></td>
                    <td style="text-align:right; font-family:Consolas,monospace;">${r.batchSize} kpl</td>
                    <td>
                        <div style="display:flex; justify-content:space-between; font-size:0.74rem; font-family:Consolas,monospace; font-weight:700; margin-bottom:2px;">
                            <span>${r.inspectedSum} / ${r.plan.sampleSize} kpl</span>
                            <span>${pct}%</span>
                        </div>
                        <div style="width:100%; height:7px; background:#e2e8f0; border-radius:2px; overflow:hidden;">
                            <div style="width:${pct}%; height:100%; background:${barColor};"></div>
                        </div>
                    </td>
                    <td style="text-align:center; font-family:Consolas,monospace; font-weight:700; color:${r.defectsSum > 0 ? '#b91c1c' : '#0f172a'};">
                        ${r.defectsSum} <span style="font-weight:normal; color:#64748b;">(max ${r.plan.ac} / Re ${r.plan.re})</span>
                    </td>
                    <td style="font-size:0.76rem;">${lastText}</td>
                    <td>${statusHtml}</td>
                    <td style="text-align:right;">${detailsBtn}</td>
                </tr>
                <tr id="aql-details-${escapeHtml(r.rowKey)}" style="display:none; background:#f8fafc;">
                    <td colspan="9" style="padding:0.7rem 1rem;"></td>
                </tr>
            `;
        }).join('');
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="9" style="color:#b91c1c;">Virhe AQL-seurannassa: ${escapeHtml(err.message)}</td></tr>`;
    }
}

function toggleAqlDetailsRow(rowKey) {
    const tr = document.getElementById('aql-details-' + rowKey);
    if (!tr) return;
    if (tr.style.display === 'table-row') {
        tr.style.display = 'none';
        return;
    }

    const logs = aqlTrackingCache[rowKey] || [];
    const innerHtml = logs.map(item => {
        const dt = new Date(item.log.created_at).toLocaleString('fi-FI');
        const who = formatOperatorInitials(item.log.operator_name);
        const samples = (item.m.samples && item.m.samples.length > 0)
            ? ` &bull; Arvot: <span style="font-family:Consolas,monospace;">[${item.m.samples.join(', ')}]</span>`
            : '';
        const note = item.log.notes ? ` &bull; Huomio: <em>${escapeHtml(item.log.notes)}</em>` : '';
        return `<div style="padding:4px 0; border-bottom:1px solid #e2e8f0; font-size:0.78rem;">
            <strong>${dt}</strong> (${escapeHtml(who)}): tarkastettu <strong>${item.m.shift_qty || '?'} kpl</strong>, virheet <strong>${item.m.value}</strong>${samples}${note}
        </div>`;
    }).join('');

    tr.firstElementChild.innerHTML = `<div style="font-weight:700; font-size:0.74rem; text-transform:uppercase; color:#475569; margin-bottom:4px;">Vuorokohtaiset AQL-kirjaukset:</div>${innerHtml}`;
    tr.style.display = 'table-row';
}

loadManagerReport();
