const AQL_LEVELS = [
    { value: 'II',    label: 'Yleinen taso II (Vakio)' },
    { value: 'I',     label: 'Yleinen taso I (Kevennetty)' },
    { value: 'III',   label: 'Yleinen taso III (Tiukennettu)' },
    { value: 'S-1',   label: 'Erikoistaso S-1' },
    { value: 'S-2',   label: 'Erikoistaso S-2' },
    { value: 'S-3',   label: 'Erikoistaso S-3' },
    { value: 'S-4',   label: 'Erikoistaso S-4' },
    { value: 'FIXED', label: 'Kiinteä kokonaismäärä (kpl)' }
];

const AQL_VALUES = ['0.065', '0.10', '0.15', '0.25', '0.40', '0.65', '1.0', '1.5', '2.5', '4.0', '6.5'];

const AQL_LOT_RANGES = [
    { min: 2,      max: 8,       'S-1':'A', 'S-2':'A', 'S-3':'A', 'S-4':'A', 'I':'A', 'II':'A', 'III':'B' },
    { min: 9,      max: 15,      'S-1':'A', 'S-2':'A', 'S-3':'A', 'S-4':'A', 'I':'A', 'II':'B', 'III':'C' },
    { min: 16,     max: 25,      'S-1':'A', 'S-2':'A', 'S-3':'B', 'S-4':'B', 'I':'B', 'II':'C', 'III':'D' },
    { min: 26,     max: 50,      'S-1':'A', 'S-2':'B', 'S-3':'B', 'S-4':'C', 'I':'C', 'II':'D', 'III':'E' },
    { min: 51,     max: 90,      'S-1':'B', 'S-2':'B', 'S-3':'C', 'S-4':'C', 'I':'C', 'II':'E', 'III':'F' },
    { min: 91,     max: 150,     'S-1':'B', 'S-2':'B', 'S-3':'C', 'S-4':'D', 'I':'D', 'II':'F', 'III':'G' },
    { min: 151,    max: 280,     'S-1':'B', 'S-2':'C', 'S-3':'D', 'S-4':'E', 'I':'E', 'II':'G', 'III':'H' },
    { min: 281,    max: 500,     'S-1':'B', 'S-2':'C', 'S-3':'D', 'S-4':'E', 'I':'F', 'II':'H', 'III':'J' },
    { min: 501,    max: 1200,    'S-1':'C', 'S-2':'C', 'S-3':'E', 'S-4':'F', 'I':'G', 'II':'J', 'III':'K' },
    { min: 1201,   max: 3200,    'S-1':'C', 'S-2':'D', 'S-3':'E', 'S-4':'G', 'I':'H', 'II':'K', 'III':'L' },
    { min: 3201,   max: 10000,   'S-1':'C', 'S-2':'D', 'S-3':'F', 'S-4':'G', 'I':'J', 'II':'L', 'III':'M' },
    { min: 10001,  max: 35000,   'S-1':'C', 'S-2':'D', 'S-3':'F', 'S-4':'H', 'I':'K', 'II':'M', 'III':'N' },
    { min: 35001,  max: 150000,  'S-1':'D', 'S-2':'E', 'S-3':'G', 'S-4':'J', 'I':'L', 'II':'N', 'III':'P' },
    { min: 150001, max: 500000,  'S-1':'D', 'S-2':'E', 'S-3':'G', 'S-4':'J', 'I':'M', 'II':'P', 'III':'Q' },
    { min: 500001, max: 99999999,'S-1':'D', 'S-2':'E', 'S-3':'H', 'S-4':'K', 'I':'N', 'II':'Q', 'III':'R' }
];

const AQL_MASTER_TABLE = {
    'A': { n: 2,    ac: { '6.5':[0,1] } },
    'B': { n: 3,    ac: { '4.0':[0,1], '6.5':[0,1] } },
    'C': { n: 5,    ac: { '2.5':[0,1], '4.0':[0,1], '6.5':[0,1] } },
    'D': { n: 8,    ac: { '1.5':[0,1], '2.5':[0,1], '4.0':[0,1], '6.5':[1,2] } },
    'E': { n: 13,   ac: { '1.0':[0,1], '1.5':[0,1], '2.5':[0,1], '4.0':[1,2], '6.5':[2,3] } },
    'F': { n: 20,   ac: { '0.65':[0,1], '1.0':[0,1], '1.5':[0,1], '2.5':[1,2], '4.0':[2,3], '6.5':[3,4] } },
    'G': { n: 32,   ac: { '0.40':[0,1], '0.65':[0,1], '1.0':[0,1], '1.5':[1,2], '2.5':[2,3], '4.0':[3,4], '6.5':[5,6] } },
    'H': { n: 50,   ac: { '0.25':[0,1], '0.40':[0,1], '0.65':[0,1], '1.0':[1,2], '1.5':[2,3], '2.5':[3,4], '4.0':[5,6], '6.5':[7,8] } },
    'J': { n: 80,   ac: { '0.15':[0,1], '0.25':[0,1], '0.40':[0,1], '0.65':[1,2], '1.0':[2,3], '1.5':[3,4], '2.5':[5,6], '4.0':[7,8], '6.5':[10,11] } },
    'K': { n: 125,  ac: { '0.10':[0,1], '0.15':[0,1], '0.25':[0,1], '0.40':[1,2], '0.65':[2,3], '1.0':[3,4], '1.5':[5,6], '2.5':[7,8], '4.0':[10,11], '6.5':[14,15] } },
    'L': { n: 200,  ac: { '0.065':[0,1], '0.10':[0,1], '0.15':[0,1], '0.25':[1,2], '0.40':[2,3], '0.65':[3,4], '1.0':[5,6], '1.5':[7,8], '2.5':[10,11], '4.0':[14,15], '6.5':[21,22] } },
    'M': { n: 315,  ac: { '0.065':[0,1], '0.10':[0,1], '0.15':[1,2], '0.25':[2,3], '0.40':[3,4], '0.65':[5,6], '1.0':[7,8], '1.5':[10,11], '2.5':[14,15], '4.0':[21,22] } },
    'N': { n: 500,  ac: { '0.065':[0,1], '0.10':[1,2], '0.15':[2,3], '0.25':[3,4], '0.40':[5,6], '0.65':[7,8], '1.0':[10,11], '1.5':[14,15], '2.5':[21,22] } },
    'P': { n: 800,  ac: { '0.065':[1,2], '0.10':[2,3], '0.15':[3,4], '0.25':[5,6], '0.40':[7,8], '0.65':[10,11], '1.0':[14,15], '1.5':[21,22] } },
    'Q': { n: 1250, ac: { '0.065':[2,3], '0.10':[3,4], '0.15':[5,6], '0.25':[7,8], '0.40':[10,11], '0.65':[14,15], '1.0':[21,22] } },
    'R': { n: 2000, ac: { '0.065':[3,4], '0.10':[5,6], '0.15':[7,8], '0.25':[10,11], '0.40':[14,15], '0.65':[21,22] } }
};

const CODE_ORDER = ['A','B','C','D','E','F','G','H','J','K','L','M','N','P','Q','R'];

function calculateAqlPlan(batchSize, level = 'II', aqlVal = '1.0', fixedQty = null) {
    const lot = Math.max(1, Number(batchSize) || 50);

    if (level === 'FIXED' || (fixedQty && Number(fixedQty) > 0)) {
        const n = Math.min(lot, Number(fixedQty) || 10);
        return { code: 'KIINTEÄ', sampleSize: n, ac: 0, re: 1, isFixed: true };
    }

    if (lot === 1) return { code: 'A', sampleSize: 1, ac: 0, re: 1, isFixed: false };

    const range = AQL_LOT_RANGES.find(r => lot >= r.min && lot <= r.max) || AQL_LOT_RANGES[AQL_LOT_RANGES.length - 1];
    let code = range[level] || range['II'];
    let idx = CODE_ORDER.indexOf(code);

    let entry = AQL_MASTER_TABLE[code];
    while (idx < CODE_ORDER.length - 1 && (!entry.ac[aqlVal])) {
        const minDefinedAql = Math.min(...Object.keys(entry.ac).map(Number));
        if (Number(aqlVal) < minDefinedAql) {
            idx++;
            code = CODE_ORDER[idx];
            entry = AQL_MASTER_TABLE[code];
        } else {
            break;
        }
    }

        const pair = entry.ac[aqlVal] || Array.of(0, 1);

    return {
        code: code,
        sampleSize: Math.min(lot, entry.n),
        ac: pair[0],
        re: pair[1],
        isFixed: false
    };
}
