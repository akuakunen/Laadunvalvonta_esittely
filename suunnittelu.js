const STAGES = [
    { key: 'PRODUCTION', label: '1. Tuotannonaikainen mittaus (Koneistus)', short: 'Tuotanto' },
    { key: 'DEBURRING',  label: '2. Purseenpoisto (Sisäinen käsityö)', short: 'Purseenpoisto' },
    { key: 'ASSEMBLY',   label: '3. Kokoonpano', short: 'Kokoonpano' },
    { key: 'POST1',      label: '4. Jälkikäsittely 1', short: 'Jälkikäsittely 1', customNameField: 'post1_name' },
    { key: 'POST2',      label: '5. Jälkikäsittely 2', short: 'Jälkikäsittely 2', customNameField: 'post2_name' },
    { key: 'SHIPPING',   label: '6. Lähetystarkastus (Pesun jälkeinen)', short: 'Lähetystarkastus' }
];

const QUICK_TEMPLATES = {
    DEBURRING: [
        { measure_name: 'Terävät särmät ja purseet poistettu', unit: 'OK/NOK' },
        { measure_name: 'Ei käsityön aiheuttamia kolhuja/naarmuja', unit: 'OK/NOK' }
    ],
    ASSEMBLY: [
        { measure_name: 'Osat oikein päin ja täydelliset', unit: 'OK/NOK' },
        { measure_name: 'Kiinnitys ja liikkuvuus OK', unit: 'OK/NOK' }
    ],
    POST1: [
        { measure_name: 'Kierteiden tulkkaus käsittelyn jälkeen', unit: 'OK/NOK' },
        { measure_name: 'Pinnan visuaalinen tarkastus OK', unit: 'OK/NOK' }
    ],
    POST2: [
        { measure_name: 'Kierteiden tulkkaus käsittelyn jälkeen', unit: 'OK/NOK' },
        { measure_name: 'Pinnoitteen visuaalinen tarkastus OK', unit: 'OK/NOK' }
    ],
    SHIPPING: [
        { measure_name: 'Kierteet ehjät (ei lytyssä pesun jälkeen)', unit: 'OK/NOK' },
        { measure_name: 'Pinnat kolhuttomat ja naarmuttomat', unit: 'OK/NOK' },
        { measure_name: 'Puhtaus ja kuivuus OK', unit: 'OK/NOK' }
    ]
};

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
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

function suggestBaseCode(code) {
    if (!code) return '';
    return code.trim().replace(/([-_. ]?(REV|R)?[0-9A-Z]{1,3})$/i, '') || code.trim();
}

let allRevisions = [];
let currentPlan = null;
let currentSpecsByStage = {};
let isNewMode = false;

async function loadAllRevisions() {
    try {
        const rows = await sbFetch('product_revisions?select=*&order=product_code.asc');
        allRevisions = rows || [];
        renderProductList();
    } catch (err) {
        document.getElementById('product-list-box').innerHTML = `<div style="color:#b91c1c;">Virhe: ${escapeHtml(err.message)}</div>`;
    }
}

function renderProductList() {
    const box = document.getElementById('product-list-box');
    const q = document.getElementById('prod-filter').value.trim().toUpperCase();
    const showObs = document.getElementById('show-obsolete-chk').checked;

    const filtered = allRevisions.filter(r => {
        if (!showObs && r.is_obsolete) return false;
        if (!q) return true;
        return r.product_code.toUpperCase().includes(q) ||
            (r.base_code && r.base_code.toUpperCase().includes(q)) ||
            (r.product_name && r.product_name.toUpperCase().includes(q));
    });

    document.getElementById('prod-count').textContent = filtered.length;
    if (filtered.length === 0) {
        box.innerHTML = '<div style="color:var(--text-muted); padding:8px;">Ei tuotteita.</div>';
        return;
    }

    box.innerHTML = '';
    filtered.forEach(r => {
        const isSelected = currentPlan && currentPlan.product_code === r.product_code && !isNewMode;
        const div = document.createElement('div');
        div.className = 'prod-item' + (isSelected ? ' active' : '');
        const badge = r.is_obsolete
            ? `<span style="background:#fef2f2; color:#b91c1c; border:1px solid #fca5a5; padding:1px 5px; font-size:0.66rem; font-weight:700; border-radius:2px;">VANHA REV</span>`
            : `<span style="background:#f0fdf4; color:#15803d; border:1px solid #86efac; padding:1px 5px; font-size:0.66rem; font-weight:700; border-radius:2px;">AKTIIVINEN</span>`;

        div.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:4px;">
                <strong style="font-family:Consolas,monospace; font-size:0.84rem;">${escapeHtml(r.product_code)}</strong>
                ${badge}
            </div>
            <div class="muted-sub" style="font-size:0.74rem; color:#475569; margin-top:2px;">${escapeHtml(r.product_name || '-')}</div>
            <div class="muted-sub" style="font-size:0.68rem; color:#64748b; font-family:Consolas,monospace;">Runko: ${escapeHtml(r.base_code)}</div>
        `;
        div.onclick = () => openProductPlan(r.product_code);
        box.appendChild(div);
    });
}

async function openProductPlan(productCode) {
    isNewMode = false;
    const rev = allRevisions.find(r => r.product_code === productCode);
    if (!rev) return;

    currentPlan = JSON.parse(JSON.stringify(rev));
    if (!Array.isArray(currentPlan.active_stages)) {
        currentPlan.active_stages = ['PRODUCTION', 'SHIPPING'];
    }

    const specs = await sbFetch('product_specs?product_code=eq.' + encodeURIComponent(productCode) + '&select=*');
    currentSpecsByStage = {};
    STAGES.forEach(s => currentSpecsByStage[s.key] = []);
    (specs || []).forEach(sp => {
        const st = sp.stage || 'PRODUCTION';
        if (!currentSpecsByStage[st]) currentSpecsByStage[st] = [];
        currentSpecsByStage[st].push(sp);
    });

    populateEditor();
    renderProductList();
}

function startNewProduct() {
    isNewMode = true;
    currentPlan = {
        product_code: '',
        product_name: '',
        base_code: '',
        is_obsolete: false,
        replaced_by: '',
        active_stages: ['PRODUCTION', 'SHIPPING'],
        post1_name: 'Jälkikäsittely 1',
        post2_name: 'Jälkikäsittely 2',
        check_interval_pcs: 20,
        notes: ''
    };
    currentSpecsByStage = {};
    STAGES.forEach(s => currentSpecsByStage[s.key] = []);
    populateEditor();
    renderProductList();
    document.getElementById('ed-product-code').focus();
}

function autoSuggestBaseCode() {
    if (!isNewMode) return;
    const code = document.getElementById('ed-product-code').value;
    document.getElementById('ed-base-code').value = suggestBaseCode(code);
}

function toggleObsoleteFields() {
    const isObs = document.getElementById('ed-is-obsolete').value === 'true';
    document.getElementById('ed-replaced-box').style.display = isObs ? 'block' : 'none';
}

function populateEditor() {
    document.getElementById('editor-empty').style.display = 'none';
    document.getElementById('editor-panel').style.display = 'block';

    const codeInput = document.getElementById('ed-product-code');
    codeInput.value = currentPlan.product_code || '';
    codeInput.disabled = !isNewMode;

    document.getElementById('ed-product-name').value = currentPlan.product_name || '';
    document.getElementById('ed-base-code').value = currentPlan.base_code || '';
    document.getElementById('ed-interval').value = currentPlan.check_interval_pcs || 20;
    document.getElementById('ed-is-obsolete').value = currentPlan.is_obsolete ? 'true' : 'false';
    document.getElementById('ed-replaced-by').value = currentPlan.replaced_by || '';
    document.getElementById('ed-notes').value = currentPlan.notes || '';
    toggleObsoleteFields();

    renderStageToggles();
    renderStageEditors();
}
function renderStageToggles() {
    const container = document.getElementById('stage-toggles');
    container.innerHTML = '';

    STAGES.forEach(st => {
        const checked = currentPlan.active_stages.includes(st.key);
        const box = document.createElement('div');
        box.className = 'stage-toggle-box' + (checked ? ' checked' : '');

        let customInputHtml = '';
        if (st.customNameField) {
            const val = currentPlan[st.customNameField] || st.short;
            customInputHtml = `
                <input type="text" value="${escapeHtml(val)}" placeholder="Vaiheen tarkka nimi"
                       style="margin:2px 0 0 0; padding:3px 6px; font-size:0.75rem;"
                       oninput="updateCustomStageName('${st.customNameField}', this.value)">
            `;
        }

        box.innerHTML = `
            <label style="display:flex; align-items:center; gap:6px; margin:0; cursor:pointer; font-weight:700; font-size:0.8rem;">
                <input type="checkbox" ${checked ? 'checked' : ''} style="width:15px; height:15px; margin:0;"
                       onchange="toggleStage('${st.key}', this.checked)">
                ${escapeHtml(st.label)}
            </label>
            ${customInputHtml}
        `;
        container.appendChild(box);
    });
}

function toggleStage(stageKey, isChecked) {
    if (isChecked) {
        if (!currentPlan.active_stages.includes(stageKey)) {
            currentPlan.active_stages.push(stageKey);
        }
    } else {
        currentPlan.active_stages = currentPlan.active_stages.filter(k => k !== stageKey);
    }
    renderStageToggles();
    renderStageEditors();
}

function updateCustomStageName(field, val) {
    currentPlan[field] = val;
    renderStageEditors();
}

function getStageDisplayTitle(st) {
    if (st.key === 'POST1' && currentPlan.post1_name) return `4. ${currentPlan.post1_name}`;
    if (st.key === 'POST2' && currentPlan.post2_name) return `5. ${currentPlan.post2_name}`;
    return st.label;
}
function renderStageEditors() {
    const container = document.getElementById('stage-editors-container');
    container.innerHTML = '';

    STAGES.forEach(st => {
        if (!currentPlan.active_stages.includes(st.key)) return;

        const list = currentSpecsByStage[st.key] || [];
        const section = document.createElement('div');
        section.className = 'stage-section';

        const quickBtnHtml = QUICK_TEMPLATES[st.key]
            ? `<button class="btn" onclick="applyQuickTemplate('${st.key}')">+ Lisää vakiotarkastukset</button>`
            : '';

        let rowsHtml = '';
        if (list.length === 0) {
            rowsHtml = `<tr><td colspan="6" style="color:var(--text-muted);">Ei vielä tarkastuskohteita tässä vaiheessa.</td></tr>`;
        } else {
            list.forEach((item, idx) => {
                const isCheck = (item.unit || '').toUpperCase() === 'OK/NOK';
                if (isCheck) {
                    rowsHtml += `
                        <tr>
                            <td><input type="text" value="${escapeHtml(item.measure_name)}" oninput="updateSpecField('${st.key}', ${idx}, 'measure_name', this.value)" style="margin:0;"></td>
                            <td colspan="3" style="color:#15803d; font-weight:600; font-size:0.76rem;">✓ Kuittausvaatimus (Kyllä / Ei)</td>
                            <td><span class="pill-ok">OK/NOK</span></td>
                            <td style="text-align:right;"><button class="btn" style="color:#b91c1c;" onclick="removeSpecRow('${st.key}', ${idx})">Poista</button></td>
                        </tr>
                    `;
                } else {
                    rowsHtml += `
                        <tr>
                            <td><input type="text" value="${escapeHtml(item.measure_name)}" oninput="updateSpecField('${st.key}', ${idx}, 'measure_name', this.value)" style="margin:0;"></td>
                            <td><input type="number" step="0.001" value="${item.nominal_value ?? ''}" oninput="updateSpecField('${st.key}', ${idx}, 'nominal_value', this.value)" style="margin:0; text-align:right; font-family:Consolas,monospace;"></td>
                            <td><input type="number" step="0.001" value="${item.tol_plus ?? ''}" oninput="updateSpecField('${st.key}', ${idx}, 'tol_plus', this.value)" style="margin:0; text-align:right; font-family:Consolas,monospace;"></td>
                            <td><input type="number" step="0.001" value="${item.tol_minus ?? ''}" oninput="updateSpecField('${st.key}', ${idx}, 'tol_minus', this.value)" style="margin:0; text-align:right; font-family:Consolas,monospace;"></td>
                            <td><input type="text" value="${escapeHtml(item.unit || 'mm')}" oninput="updateSpecField('${st.key}', ${idx}, 'unit', this.value)" style="margin:0; width:65px; text-align:center;"></td>
                            <td style="text-align:right;"><button class="btn" style="color:#b91c1c;" onclick="removeSpecRow('${st.key}', ${idx})">Poista</button></td>
                        </tr>
                    `;
                }
            });
        }

        section.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:0.6rem;">
                <strong style="font-size:0.9rem; text-transform:uppercase; color:#0f172a;">${escapeHtml(getStageDisplayTitle(st))}</strong>
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    ${quickBtnHtml}
                    <button class="btn btn-primary" onclick="addSpecRow('${st.key}', 'NUM')">+ Numeerinen mitta</button>
                    <button class="btn" onclick="addSpecRow('${st.key}', 'CHECK')">+ OK/NOK -kuittaus</button>
                </div>
            </div>
            <div style="overflow-x:auto;">
                <table class="sheet-table">
                    <thead>
                        <tr>
                            <th>Mitan / Tarkastuskohdan nimi</th>
                            <th style="width:110px; text-align:right;">Nimellisarvo</th>
                            <th style="width:110px; text-align:right;">+ Toleranssi</th>
                            <th style="width:110px; text-align:right;">- Toleranssi</th>
                            <th style="width:85px; text-align:center;">Yksikkö</th>
                            <th style="width:75px; text-align:right;">Toiminto</th>
                        </tr>
                    </thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>
        `;
        container.appendChild(section);
    });
}

function addSpecRow(stageKey, kind) {
    if (!currentSpecsByStage[stageKey]) currentSpecsByStage[stageKey] = [];
    currentSpecsByStage[stageKey].push(kind === 'CHECK'
        ? { measure_name: '', nominal_value: 1, tol_plus: 0, tol_minus: 0, unit: 'OK/NOK', stage: stageKey }
        : { measure_name: '', nominal_value: 0, tol_plus: 0.05, tol_minus: -0.05, unit: 'mm', stage: stageKey }
    );
    renderStageEditors();
}

function applyQuickTemplate(stageKey) {
    const tpl = QUICK_TEMPLATES[stageKey] || [];
    if (!currentSpecsByStage[stageKey]) currentSpecsByStage[stageKey] = [];
    tpl.forEach(item => {
        if (!currentSpecsByStage[stageKey].some(e => e.measure_name === item.measure_name)) {
            currentSpecsByStage[stageKey].push({
                measure_name: item.measure_name, nominal_value: 1, tol_plus: 0, tol_minus: 0, unit: 'OK/NOK', stage: stageKey
            });
        }
    });
    renderStageEditors();
}

function updateSpecField(stageKey, idx, field, val) {
    currentSpecsByStage[stageKey][idx][field] = val;
}

function removeSpecRow(stageKey, idx) {
    currentSpecsByStage[stageKey].splice(idx, 1);
    renderStageEditors();
}
async function copyFromAnotherProduct() {
    const sourceCode = prompt('Anna sen tuotekoodin nimi, jolta kopioidaan vaiheet ja mitat pohjaksi:', '');
    if (!sourceCode || !sourceCode.trim()) return;
    const clean = sourceCode.trim();

    try {
        const [revRows, specRows] = await Promise.all([
            sbFetch('product_revisions?product_code=eq.' + encodeURIComponent(clean)),
            sbFetch('product_specs?product_code=eq.' + encodeURIComponent(clean))
        ]);

        if ((!revRows || revRows.length === 0) && (!specRows || specRows.length === 0)) {
            alert('Tuotekoodia "' + clean + '" ei löytynyt.');
            return;
        }

        if (revRows && revRows[0]) {
            const src = revRows[0];
            currentPlan.active_stages = Array.isArray(src.active_stages) ? [...src.active_stages] : ['PRODUCTION', 'SHIPPING'];
            currentPlan.post1_name = src.post1_name || 'Jälkikäsittely 1';
            currentPlan.post2_name = src.post2_name || 'Jälkikäsittely 2';
            currentPlan.check_interval_pcs = src.check_interval_pcs || 20;
            if (!document.getElementById('ed-product-name').value) {
                document.getElementById('ed-product-name').value = src.product_name || '';
            }
            if (!document.getElementById('ed-base-code').value) {
                document.getElementById('ed-base-code').value = src.base_code || suggestBaseCode(clean);
            }
        }

        currentSpecsByStage = {};
        STAGES.forEach(s => currentSpecsByStage[s.key] = []);
        (specRows || []).forEach(sp => {
            const st = sp.stage || 'PRODUCTION';
            if (!currentSpecsByStage[st]) currentSpecsByStage[st] = [];
            currentSpecsByStage[st].push({
                measure_name: sp.measure_name,
                nominal_value: sp.nominal_value,
                tol_plus: sp.tol_plus,
                tol_minus: sp.tol_minus,
                unit: sp.unit,
                stage: st
            });
        });

        renderStageToggles();
        renderStageEditors();
        alert(`Tiedot kopioitu tuotteelta ${clean}. Muista tarkistaa muutokset ja painaa TALLENNA SUUNNITELMA.`);
    } catch (err) {
        alert('Virhe kopioinnissa: ' + err.message);
    }
}

async function saveFullPlan() {
    const productCode = document.getElementById('ed-product-code').value.trim();
    const baseCode = document.getElementById('ed-base-code').value.trim();
    if (!productCode || !baseCode) {
        alert('Tuotekoodi ja Tuoteperhe / Runkokoodi ovat pakollisia!');
        return;
    }

    const btn = document.getElementById('btn-save-plan');
    btn.disabled = true;
    btn.textContent = 'Tallennetaan...';

    const revPayload = {
        product_code: productCode,
        product_name: document.getElementById('ed-product-name').value.trim() || null,
        base_code: baseCode,
        is_obsolete: document.getElementById('ed-is-obsolete').value === 'true',
        replaced_by: document.getElementById('ed-replaced-by').value.trim() || null,
        active_stages: currentPlan.active_stages,
        post1_name: currentPlan.post1_name || 'Jälkikäsittely 1',
        post2_name: currentPlan.post2_name || 'Jälkikäsittely 2',
        check_interval_pcs: parseInt(document.getElementById('ed-interval').value, 10) || 20,
        notes: document.getElementById('ed-notes').value.trim() || null,
        updated_at: new Date().toISOString()
    };

    const specsToInsert = [];
    for (const stageKey of currentPlan.active_stages) {
        const list = currentSpecsByStage[stageKey] || [];
        for (const item of list) {
            const name = (item.measure_name || '').trim();
            if (!name) {
                alert('Täytä kaikkien mitta- ja tarkastusrivien nimet ennen tallennusta!');
                btn.disabled = false;
                btn.textContent = 'TALLENNA SUUNNITELMA';
                return;
            }
            const isCheck = (item.unit || '').toUpperCase() === 'OK/NOK';
            specsToInsert.push({
                product_code: productCode,
                stage: stageKey,
                measure_name: name,
                nominal_value: isCheck ? 1 : Number(item.nominal_value || 0),
                tol_plus: isCheck ? 0 : Number(item.tol_plus || 0),
                tol_minus: isCheck ? 0 : Number(item.tol_minus || 0),
                unit: isCheck ? 'OK/NOK' : (item.unit || 'mm')
            });
        }
    }

    try {
        await sbFetch('product_revisions?on_conflict=product_code', {
            method: 'POST',
            headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify(revPayload)
        });

        await sbFetch('product_specs?product_code=eq.' + encodeURIComponent(productCode), {
            method: 'DELETE',
            headers: { 'Prefer': 'return=minimal' }
        });

        if (specsToInsert.length > 0) {
            await sbFetch('product_specs', {
                method: 'POST',
                headers: { 'Prefer': 'return=minimal' },
                body: JSON.stringify(specsToInsert)
            });
        }

        alert('Tarkastussuunnitelma ja revisiotiedot tallennettu!');
        await loadAllRevisions();
        await openProductPlan(productCode);
    } catch (err) {
        alert('Virhe tallennuksessa: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.textContent = 'TALLENNA SUUNNITELMA';
    }
}

loadAllRevisions();

