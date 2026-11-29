// Original pictograms, drawn in a single overhead projection.
const car=(paint:string,roof:string)=>`<rect x="20" y="5" width="24" height="54" rx="8" fill="${paint}"/><path fill="#284650" d="m23 17 18 0-2 8H25zM25 41h14l2 7H23z"/><path stroke="#f5ce84" d="M22 10h5m10 0h5"/><path stroke="#dd5551" d="M22 55h5m10 0h5"/>${roof}`;
const art=[
 '<rect x="5" y="14" width="54" height="36" rx="4" fill="#b8afa2"/><rect x="9" y="18" width="46" height="22" rx="2" fill="#673a43"/><circle cx="19" cy="30" r="6" fill="#dedbc2"/><circle cx="45" cy="30" r="6" fill="#dedbc2"/><path d="M20 44h24" stroke="#363039" stroke-width="3"/>',
 '<rect x="6" y="18" width="52" height="30" rx="6" fill="#465360" stroke="#a8b1ac"/><rect x="11" y="23" width="34" height="15" rx="2" fill="#bdd788"/><text x="14" y="34" font-size="10" fill="#253922">02:17</text><circle cx="51" cy="35" r="3" fill="#ed9851"/>',
 '<circle cx="24" cy="21" r="11" fill="none" stroke="#c7d4d1" stroke-width="4"/><path fill="#f4c967" d="m31 25 23 20-5 6-6-5-4 4-4-4 3-5-13-11z"/><path fill="#8aa7ae" d="m16 28-6 25 8 2 2-7 4 1 1-5-4-1 3-13z"/>',
 car('#f2b84f','<path fill="#303437" d="M22 28h5v5h-5zm5 5h5v5h-5zm5-5h5v5h-5zm5 5h5v5h-5z"/>'),
 car('#e1dfcd','<g stroke="#776454" stroke-width="2"><path d="M27 21v25m10-25v25M27 24h10m-10 6h10m-10 6h10m-10 6h10"/></g>'),
 car('#cc495e','<path stroke="#342c36" stroke-width="5" d="M35 6v10m0 9v16m0 8v9"/>'),
 '<rect x="15" y="7" width="34" height="50" rx="4" fill="#8bbdc3"/><rect x="19" y="10" width="26" height="6" fill="#ffdd95"/><path d="M25 22q-7 7 2 22l5-3-4-6-2 1q-3-6 0-8l3-1-1-5z" fill="#283d46"/><path d="M34 26h9m-9 5h9m-9 5h9" stroke="#36545c" stroke-width="3"/>'
];
export const pictogram=(symbol:number)=>`<svg aria-hidden="true" viewBox="0 0 64 64">${art[symbol]}</svg>`;
